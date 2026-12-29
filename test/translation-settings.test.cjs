'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {Library} = require('../src/core/library.cjs')
const {serviceActions} = require('../src/core/services.cjs')
const {preferences, savePrefs} = require('../src/core/preferences.cjs')
const {createStorage} = require('../src/core/cloud-storage.cjs')
const {syncLibrary} = require('../src/core/cloud-sync.cjs')

const pair = {source:'en', target:'zh-CN'}
const deepl = {...pair, provider:'deepl', endpoint:'https://api-free.deepl.com/v2/translate'}
const mtran = {...pair, provider:'mtranserver', endpoint:'http://localhost:8989/translate', domain:'script'}
const request = {...pair, text:'Selected PDF text'}

function setup(t) {
  const scratch = path.resolve(__dirname, '..', '.scratch')
  fs.mkdirSync(scratch, {recursive:true})
  const root = fs.mkdtempSync(path.join(scratch, 'translation-'))
  const open = new Map(), calls = [], secrets = new Map()
  // A stand-in for Electron safeStorage. Only the opaque handle reaches SQLite.
  const safe = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const handle = 'opaque-' + secrets.size
      secrets.set(handle, value)
      return Buffer.from(handle)
    },
    decryptString(buffer) {
      const handle = buffer.toString()
      if (!secrets.has(handle)) throw Error('Unknown handle')
      return secrets.get(handle)
    }
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = options.body && JSON.parse(options.body)
    calls.push({url, body, auth:options.headers.Authorization})
    return Response.json(body?.from ? {result:'本地译文'} : {translations:[{text:'译文'}]})
  })
  function device(name = 'A') {
    open.get(name)?.close()
    const lib = new Library(path.join(root, name))
    open.set(name, lib)
    const stored = () => lib.db.prepare('SELECT data FROM local_services WHERE name=?').get('translation')?.data
    return {lib, stored, ...serviceActions(lib, safe)}
  }
  t.after(() => {
    for (const lib of open.values()) lib.close()
    assert.equal(path.dirname(root), scratch)
    assert.match(path.basename(root), /^translation-[\w-]+$/)
    fs.rmSync(root, {recursive:true, force:true, maxRetries:5})
  })
  return {device, safe, calls, root}
}

test('2.5.2 credentials remain usable on first open and after saving a different provider', async t => {
  const {device, safe, calls} = setup(t)
  const a = device()
  const secret = safe.encryptString('mock-legacy-key').toString('base64')
  const old = JSON.stringify({provider:'deepl', endpoint:deepl.endpoint, model:'', secret})
  a.lib.db.prepare('INSERT INTO local_services(name,data) VALUES(?,?)').run('translation', old)
  savePrefs(a.lib, {trSource:'ja', trTarget:'zh-TW'})
  const status = a.translationStatus()
  assert.equal(status.hasKey, true)
  assert.equal(status.profiles.deepl.hasKey, true)
  assert.equal(status.source, 'ja')
  assert.equal(status.target, 'zh-TW')
  assert.equal(status.pdfAuto, false)
  assert.equal(a.stored(), old)
  assert.ok(!JSON.stringify(status).includes(secret))
  await a.translate(request)
  a.translationSave({...mtran, key:'mock-local-key'})
  const reopened = device()
  assert.equal(JSON.parse(reopened.stored()).profiles.deepl.secret, secret)
  assert.equal(reopened.translationStatus().profiles.mtranserver.domain, 'script')
  await reopened.translate({...request, provider:'deepl'})
  await reopened.translate(request)
  assert.deepEqual(calls.map(r => r.auth), ['DeepL-Auth-Key mock-legacy-key', 'DeepL-Auth-Key mock-legacy-key', 'Bearer mock-local-key'])
  assert.doesNotMatch(reopened.stored() + JSON.stringify(reopened.translationStatus()), /mock-legacy-key|mock-local-key/)
})

test('profiles sharing an address never share credentials and clearing one survives restart', async t => {
  const {device, calls} = setup(t)
  const a = device(), other = {...deepl, provider:'deeplpro'}
  a.translationSave({...deepl, key:'mock-A'})
  a.translationSave(other)
  assert.equal(a.translationStatus().hasKey, false)
  a.translationSave({...other, key:'mock-B'})
  a.translationSave({...deepl, key:''})
  await a.translate(request)
  a.translationSave({...deepl, forgetKey:true, key:'ignored', pdfAuto:true})
  const reopened = device(), status = reopened.translationStatus()
  assert.equal(status.hasKey, false)
  assert.equal(status.pdfAuto, false)
  assert.equal(status.profiles.deeplpro.hasKey, true)
  await assert.rejects(reopened.translate(request), /密钥/)
  await reopened.translate({...request, provider:'deeplpro'})
  assert.deepEqual(calls.map(r => r.auth), ['DeepL-Auth-Key mock-A', 'DeepL-Auth-Key mock-B'])
})

test('testing uses the fixed sample and never saves draft settings or reuses a key at a changed address', async t => {
  const {device, calls} = setup(t)
  const a = device()
  a.translationSave({...mtran, key:'mock-saved'})
  const before = a.stored(), prefs = preferences(a.lib)
  const draft = {...mtran, source:'fr', target:'ja', text:'Private text', pdfAuto:true}
  const endpoint = 'https://local-test.example.org/translate'
  await a.translationTest(draft)
  await a.translationTest({...draft, endpoint})
  await a.translationTest({...draft, endpoint, key:'mock-new'})
  await a.translationTest({...draft, forgetKey:true})
  assert.deepEqual(calls.map(r => r.auth), ['Bearer mock-saved', undefined, 'Bearer mock-new', undefined])
  for (const call of calls) assert.deepEqual(call.body, {text:'Hello, world!', from:'en', to:'zh-Hans'})
  assert.equal(a.stored(), before)
  assert.deepEqual(preferences(a.lib), prefs)
  a.translationSave({...mtran, endpoint})
  const reopened = device()
  assert.equal(reopened.translationStatus().hasKey, false)
  await reopened.translate(request)
  assert.equal(calls.at(-1).url, endpoint)
  assert.equal(calls.at(-1).auth, undefined)
})

test('PDF auto translation requires explicit local consent for the active provider only', async t => {
  const {device, calls} = setup(t)
  const a = device(), selection = {...request, automatic:true}
  assert.throws(() => a.translate(selection), /自动翻译/)
  a.translationSave({...deepl, key:'mock-only', pdfAuto:'true'})
  assert.throws(() => a.translate(selection), /自动翻译/)
  a.translationSave({...mtran, pdfAuto:true, pdfWords:false, pdfDelay:1250, pdfMin:7,
    fallbacks:['missing', 'mtranserver', 'deepl', 'deepl', 'bing', 'google']})
  const reopened = device(), status = reopened.translationStatus()
  assert.deepEqual(status.fallbacks, ['deepl', 'bing'])
  assert.equal(status.pdfWords, false)
  assert.equal(status.pdfDelay, 1250)
  assert.equal(status.pdfMin, 7)
  assert.throws(() => reopened.translate({...selection, provider:'deepl'}), /自动翻译/)
  assert.equal(calls.length, 0)
  assert.equal(await reopened.translate(selection), '本地译文')
  reopened.translationSave({...mtran, pdfAuto:false, pdfDelay:0, pdfMin:101})
  assert.throws(() => reopened.translate(selection), /自动翻译/)
  assert.equal(calls.length, 1)
  assert.equal(reopened.translationStatus().pdfDelay, 800)
  assert.equal(reopened.translationStatus().pdfMin, 3)
  assert.equal(await reopened.translate(request), '本地译文')
})

test('extended language choices, service profiles and PDF consent do not reach a second device', async t => {
  const {device, root} = setup(t)
  const a = device(), b = device('B')
  const storage = createStorage({type:'folder', folder:root})
  const sync = lib => syncLibrary(lib, storage, 'translation-test')
  const portable = {trSource:'ja', trTarget:'fr', theme:'dark'}
  savePrefs(a.lib, portable)
  a.translationSave({...mtran, source:'en-GB', target:'pt-BR', pdfAuto:true, key:'mock-device-only'})
  const reopened = device()
  assert.equal(reopened.translationStatus().source, 'en-GB')
  assert.equal(reopened.translationStatus().target, 'pt-BR')
  assert.deepEqual(preferences(reopened.lib), portable)
  await sync(reopened.lib)
  const [head] = await storage.list('heads')
  const raw = await storage.get('heads/' + head, 1024 * 1024)
  assert.doesNotMatch(raw.toString(), /mtranserver|localhost|mock-device-only|pdfAuto|en-GB|pt-BR/)
  await sync(b.lib)
  assert.deepEqual(preferences(b.lib), portable)
  assert.equal(b.translationStatus().pdfAuto, false)
  assert.equal(b.translationStatus().provider, 'google')
  assert.equal(b.stored(), undefined)
  reopened.translationSave({...mtran, source:'en-GB', target:'zh-TW'})
  assert.equal(reopened.translationStatus().target, 'zh-TW')
  assert.equal(reopened.translationStatus().source, 'en-GB')
  assert.deepEqual(preferences(reopened.lib), {...portable, trTarget:'zh-TW'})
  reopened.translationSave(mtran)
  assert.equal(reopened.translationStatus().source, 'en')
  assert.equal(reopened.translationStatus().target, 'zh-CN')
})

test('invalid settings or unavailable local encryption leave saved profiles and preferences unchanged', t => {
  const {device, safe, calls} = setup(t)
  const a = device()
  a.translationSave({...deepl, key:'mock-preserved'})
  const before = a.stored(), prefs = preferences(a.lib)
  for (const patch of [{provider:'bad'}, {target:'auto'}, {target:'en'}, {source:'bad'}, {region:'a\nb'},
    {endpoint:'http://example.org/'}, {endpoint:'https://example.org/?key=mock'}]) {
    assert.throws(() => a.translationSave({...mtran, ...patch}))
  }
  safe.isEncryptionAvailable = () => false
  assert.throws(() => a.translationSave({...mtran, key:'mock-unsaved'}), /加密/)
  assert.deepEqual(preferences(a.lib), prefs)
  assert.equal(a.stored(), before)
  assert.equal(calls.length, 0)
})
