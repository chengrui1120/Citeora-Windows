'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { translate } = require('../src/core/translation.cjs')
const { split } = require('../src/ui/translation-math.js')

const google = { provider: 'google', source: 'en', target: 'zh-CN' }
const fraction = '$f_{s}=\\frac{1}{T_{s}}$'
const sum = '$\\sum_{\\ell=1}^{L}\\beta_{\\ell}=1$'
const display = '$$\\begin{aligned}a&=b \\\\\n c&=d\\end{aligned}$$'

function mockGoogle(t, respond) {
  return t.mock.method(globalThis, 'fetch', async link => {
    const q = new URL(link).searchParams.get('q')
    return Response.json([[[respond(q)]]])
  })
}

test('renderer and service split the same mixed formulas without changing the raw selection', () => {
  const input = 'Given $x$$y$, \\( t > 0 \\) and ' + display + ' or \\[p=q\\].'
  const expected = [
    'Given ', { raw:'$x$',tex:'x',display:false }, { raw:'$y$',tex:'y',display:false },
    ', ', { raw:'\\( t > 0 \\)',tex:'t > 0',display:false }, ' and ',
    { raw:display, tex:display.slice(2,-2), display:true },
    ' or ', { raw:'\\[p=q\\]',tex:'p=q',display:true }, '.'
  ]
  assert.deepEqual(split(input), expected)
  const script = fs.readFileSync(require.resolve('../src/ui/translation-math.js'), 'utf8')
  const browser = vm.runInNewContext(script + '\nglobalThis.CiteoraTranslationMath')
  assert.deepEqual(JSON.parse(JSON.stringify(browser.split(input))), expected)
})

test('currency, escaped delimiters and unmatched expressions remain ordinary text', () => {
  for (const plain of ['A $5 and $10.50 fee', 'Fee $10–$20.', '成本 $12，售价 $15。', '\\$x\\$ or \\\\(a\\\\)',
    '$unfinished', '\\[unfinished', 'A $5 item.']) assert.deepEqual(split(plain), [plain])
  const text = 'Cost $5 and $x_i$, then $1 + 2$ or $\\text{\\$}$'
  assert.deepEqual(split(text).filter(p => p.tex).map(p => p.tex), ['x_i','1 + 2','\\text{\\$}'])
})

test('one mixed sentence, one request, no raw equation, full-width and spaced markers restored', async t => {
  const fetch = mockGoogle(t, q => {
    assert.equal(q, 'Given [[M1]], assume [[M2]]. Then [[M3]].')
    return '已知［［ Ｍ １ ］］，假设[[ m 2 ]]。则【【M3】】。'
  })
  const text = 'Given ' + fraction + ', assume ' + sum + '. Then ' + display + '.'
  assert.equal(await translate({ ...google, text }), '已知' + fraction + '，假设' + sum + '。则' + display + '。')
  assert.equal(fetch.mock.callCount(), 1)
})

test('formula identifiers follow the translated sentence and avoid original literal markers', async t => {
  mockGoogle(t, q => {
    assert.equal(q, 'From [[M1]]: [[M2]] is greater than [[M3]].')
    return '根据 [[M1]]，[[M3]] 小于 [[M2]]。'
  })
  const text = 'From [[M1]]: $a$ is greater than $b$.'
  assert.equal(await translate({ ...google, text }), '根据 [[M1]]，$b$ 小于 $a$。')
})

test('pure equations, punctuation and equation numbers never contact a translation provider', async t => {
  const fetch = mockGoogle(t, () => '')
  for (const text of [fraction, display + ' (20)\n' + sum + '。', '$x$$y$', '\\[p=q\\]']) {
    assert.equal(await translate({ ...google, text }), text)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('a formula is atomic across byte-limited chunks even when its LaTeX exceeds the limit', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async link => {
    const q = new URL(link).searchParams.get('q')
    requests.push(q)
    return Response.json({ responseData: { translatedText: q } })
  })
  const long = '$$' + 'x_{i}+'.repeat(100) + 'z$$'
  const text = 'A'.repeat(478) + long + ('中🦊 文 ' + fraction + ' and ' + sum + '.\n').repeat(80)
  assert.equal(await translate({ ...google, provider:'mymemory', text }), text)
  assert.ok(requests.length > 1)
  for (const q of requests) {
    assert.ok(Buffer.byteLength(q) <= 480)
    assert.doesNotMatch(q.replace(/\[\[M\d+\]\]/g, ''), /[\[\]\\{}$]/)
  }
})

test('loss, duplication or unknown numbers fail safely without billing for retries', async t => {
  const damaged = ['translation without markers', '[[M1]] [[M1]] [[M2]]', '[[M1]] [[M2]] [[M3]]',
    '[[M1]] [[N2]]', '$[[M1]]$ and [[M2]]', '[[M1]] [[M2]] $extra$']
  const fetch = mockGoogle(t, () => damaged.shift())
  const text = 'Check ' + fraction + ' and ' + sum
  const attempts = damaged.length
  for (let i = 1; i <= attempts; i++) {
    await assert.rejects(translate({ ...google, text }), /未能保留公式的位置/)
    assert.equal(fetch.mock.callCount(), i)
  }
})

test('language models receive only prose and a reminder to preserve the opaque markers', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const {messages} = JSON.parse(options.body)
    assert.match(messages[0].content, /placeholder/)
    assert.equal(messages[1].content, 'Given [[M1]].')
    return Response.json({ choices:[{ message:{ content:'已知 [[M1]]。' } }] })
  })
  const result = await translate({ ...google, provider:'openai', model:'mock', endpoint:'http://localhost:9999', text:'Given ' + fraction + '.' })
  assert.equal(result, '已知 ' + fraction + '。')
  assert.equal(fetch.mock.callCount(), 1)
})
