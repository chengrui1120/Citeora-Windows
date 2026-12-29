'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createHash } = require('node:crypto')
const { setImmediate } = require('node:timers/promises')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { updateActions } = require('../src/core/update-actions.cjs')

const interval = 6 * 60 * 60 * 1000
const latest = 'https://api.github.com/repos/chengrui1120/Citeora-Windows/releases/latest'
const version = '2.6.0', name = 'Citeora-Setup-' + version + '-x64.exe'
const url = 'https://github.com/chengrui1120/Citeora-Windows/releases/download/' + version + '/' + name
const bytes = Buffer.from('inert test fixture')
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const release = { tag_name: version, assets: [{ name, size: bytes.length, state: 'uploaded', digest, browser_download_url: url }] }

async function setup(t, automatic = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'citeora-update-actions-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await setImmediate() // Drain the mocked fetch and response stream.
  }
  const requests = [], events = [], steps = []
  const options = { enabled: true, busy: false, response: 1, launchError: '' }
  t.mock.method(globalThis, 'fetch', async address => {
    requests.push(address)
    if (address === latest) {
      if (options.hold) await options.hold
      return Response.json(release)
    }
    if (address === url) return new Response(bytes)
    throw Error('Unexpected request')
  })
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false, isCrashed: () => false,
      send: (channel, state) => events.push([channel, state.phase])
    },
    close() { steps.push('close'); this.emit('closed') }
  })
  const { actions, schedule } = updateActions({
    app: { getVersion: () => '2.5.2', getPath: () => root },
    win, automatic, enabled: () => options.enabled, busy: () => options.busy, english: () => false,
    dialog: { async showMessageBox() { steps.push('confirm'); return { response: options.response } } },
    shell: { async openPath(file) { steps.push(file); return options.launchError } }
  })
  return { root, tick, requests, events, steps, options, win, actions, schedule }
}

test('startup waits six seconds and rechecks an available release every six hours without duplicate timers', async t => {
  const { tick, requests, events, actions, schedule } = await setup(t)
  schedule()
  schedule()
  await tick(5999)
  assert.deepEqual(requests, [])
  await tick(1)
  assert.deepEqual(actions.updateStatus(), { phase: 'available', version, size: bytes.length })
  assert.deepEqual(requests, [latest])
  await tick(interval - 1)
  assert.deepEqual(requests, [latest])
  await tick(1)
  await tick(interval)
  assert.deepEqual(requests, [latest, latest, latest])
  assert.deepEqual(events, Array(3).fill([['app-update', 'checking'], ['app-update', 'available']]).flat())
})

test('disabling checks cancels timers but allows manual checks, and closing prevents rescheduling', async t => {
  const { tick, requests, options, actions, win, schedule } = await setup(t)
  options.enabled = false
  schedule()
  await tick(interval)
  assert.deepEqual(requests, [])
  assert.equal((await actions.checkUpdate()).phase, 'available')
  options.enabled = true
  schedule()
  await tick(6000)
  assert.deepEqual(requests, [latest, latest])
  win.emit('closed')
  schedule()
  await tick(interval)
  assert.deepEqual(requests, [latest, latest])
})

test('unpackaged apps allow manual checks only', async t => {
  const { tick, requests, actions, schedule } = await setup(t, false)
  schedule()
  await tick(interval)
  assert.deepEqual(requests, [])
  assert.equal((await actions.checkUpdate()).phase, 'available')
  await tick(interval)
  assert.deepEqual(requests, [latest])
})

test('an in-flight check is shared and a closed window receives no late response', async t => {
  const { tick, options, requests, events, actions, win } = await setup(t)
  let releaseCheck
  options.hold = new Promise(resolve => { releaseCheck = resolve })
  await tick(6000)
  assert.equal((await actions.checkUpdate()).phase, 'checking')
  await tick(interval)
  assert.deepEqual(requests, [latest])
  win.emit('closed')
  releaseCheck()
  await tick(interval)
  assert.deepEqual(requests, [latest])
  assert.deepEqual(events, [['app-update', 'checking']])
})

test('only confirmation launches the verified local file and only a successful launch closes the window', async t => {
  const { root, tick, requests, steps, actions, options } = await setup(t)
  await tick(6000)
  await actions.installUpdate(version)
  assert.deepEqual(steps, [])
  const download = actions.downloadUpdate(version)
  assert.equal((await actions.downloadUpdate(version)).phase, 'downloading')
  assert.equal((await download).phase, 'ready')
  await tick(interval)
  assert.equal((await actions.checkUpdate()).phase, 'ready')
  assert.deepEqual(requests, [latest, url])
  await actions.installUpdate('other.exe')
  options.busy = true
  assert.equal((await actions.installUpdate(version)).error, 'UPDATE_BUSY')
  assert.deepEqual(steps, [])
  options.busy = false
  assert.equal((await actions.installUpdate(version)).phase, 'ready')
  assert.deepEqual(steps, ['confirm'])
  options.response = 0
  options.launchError = 'mock launch failure'
  assert.equal((await actions.installUpdate(version)).error, 'UPDATE_LAUNCH')
  const file = steps[2]
  assert.equal(path.dirname(path.dirname(file)), path.join(root, 'Updates'))
  assert.equal(path.basename(file), name)
  assert.deepEqual(await fs.readFile(file), bytes)
  assert.deepEqual(steps, ['confirm', 'confirm', file])
  options.launchError = ''
  await actions.installUpdate(version)
  assert.deepEqual(steps, ['confirm', 'confirm', file, 'confirm', file, 'close'])
  await tick(interval)
  assert.deepEqual(requests, [latest, url])
})
