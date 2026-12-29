'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  decodeBibliography, parseRecords, formatRecords, lookup, downloadPdf, readFeed
} = require('../src/core/bibliography.cjs')

const sample = {
  itemType: 'journalArticle', title: 'Windows & Nature', author: 'Sam Jones; 李明',
  publication: 'Science', volume: '12', issue: '8', pages: '100-105', year: 2025,
  doi: '10.1234/test', bibKey: 'Jones2025', summary: 'Science and computers.'
}

test('metadata file decoding supports UTF-8, both UTF-16 byte orders and Chinese GBK', () => {
  const value = 'TY  - JOUR\r\nTI  - 中文\r\nER  - '
  for (const input of [
    Buffer.from(value), Buffer.from('\ufeff' + value),
    Buffer.from(value, 'utf16le'), Buffer.from(value, 'utf16le').swap16(),
    Buffer.from('\ufeff' + value, 'utf16le'), Buffer.from('\ufeff' + value, 'utf16le').swap16(),
    Buffer.from('TY  - JOUR\r\nTI  - \xd6\xd0\xce\xc4\r\nER  - ', 'latin1')
  ]) {
    assert.equal(decodeBibliography(input), value)
    assert.equal(parseRecords(decodeBibliography(input), '.ris')[0].title, '中文')
  }
  const declared = Buffer.from('<?xml version="1.0" encoding="GBK"?><title>\xd6\xd0\xce\xc4</title>', 'latin1')
  assert.match(decodeBibliography(declared), /<title>中文<\/title>/)
  assert.throws(() => decodeBibliography(Buffer.from([255, 254, 12])), /编码/)
  assert.throws(() => decodeBibliography(Buffer.alloc(32)), /编码/)
})

test('BibTeX handles string macros, nested braces, multiple records and Chinese names', () => {
  const rows = parseRecords('\uFEFF' + [
    '@string{journalName = "Journal of " # "Science"}',
    '@article{ab, author={Jones, Sam and 李明}, journal=journalName, title={{AI} in Science},',
    'year=2025, pages={1--7}, doi={https://doi.org/10.1234/test}}',
    '@inproceedings{cd, title={中文会议}, booktitle={会议论文集}, year={2024}}'
  ].join('\r\n'), '.bib')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].bibKey, 'ab')
  assert.equal(rows[0].title, 'AI in Science')
  assert.equal(rows[0].publication, 'Journal of Science')
  assert.equal(rows[0].pages, '1-7')
  assert.equal(rows[0].author, 'Sam Jones; 李明')
  assert.equal(rows[0].doi, '10.1234/test')
  assert.equal(rows[1].itemType, 'conferencePaper')
  assert.equal(rows[1].year, 2024)
})

test('RIS preserves multiline abstracts and multiple keywords', () => {
  const [entry] = parseRecords('TY  - JOUR\nTI  - Title\nPY  - 2022/03/09\nAU  - Li, Ming\n' +
    'KW  - test\nKW  - 测试\nAB  - Android and\n Windows.\nER  -\n', '.ris')
  assert.equal(entry.summary, 'Android and Windows.')
  assert.equal(entry.year, 2022)
  assert.equal(entry.keywords, 'test, 测试')
  assert.equal(entry.author, 'Li, Ming')
})

test('CSL-JSON maps dates, publishers, authors, tags and conference metadata', () => {
  const [entry] = parseRecords(JSON.stringify({
    title: '测试', 'container-title': 'Conf. 2025', type: 'paper-conference',
    author: [{ given: '明', family: '李' }, { literal: 'Research Team' }],
    issued: { 'date-parts': [[2025, 6]] }, publisher: 'Press', tags: ['引用']
  }), '.json')
  assert.equal(entry.author, '李明; Research Team')
  assert.equal(entry.itemType, 'conferencePaper')
  assert.equal(entry.publisher, 'Press')
  assert.equal(entry.year, 2025)
  assert.deepEqual(entry.tags, ['引用'])
})

test('structured exports preserve key fields when imported again', () => {
  for (const [style, ext] of Object.entries({ endnote: '.xml', csljson: '.json', bibtex: '.bib', ris: '.ris' })) {
    const text = formatRecords([sample], style)
    const [entry] = parseRecords(text, ext)
    for (const field of ['title', 'year', 'doi', 'publication', 'volume', 'issue', 'pages', 'itemType']) {
      assert.equal(entry[field], sample[field], style + ' ' + field)
    }
    assert.match(entry.author, /Jones/)
    assert.match(entry.author, /李明/)
  }
  const duplicate = formatRecords([sample, sample], 'bibtex')
  assert.match(duplicate, /@article\{Jones2025-2,/)
})

test('all 22 Citeora citation styles produce output without missing values', () => {
  const styles = [
    'bibtex', 'apa', 'mla', 'chicago', 'harvard', 'vancouver', 'ieee', 'acs', 'gbt7714',
    'ris', 'endnote', 'csljson', 'refer', 'refworks', 'mods', 'coins', 'text', 'nature',
    'aip', 'ama', 'chicago-notes', 'gbt-author-date'
  ]
  for (const style of styles) {
    const text = formatRecords([sample, { title: 'A test', year: 2025 }], style)
    assert.ok(text.length > 20, style)
    assert.doesNotMatch(text, /(?:undefined|NaN)/i, style)
  }
  assert.match(formatRecords([sample], 'apa'), /Jones, S\./)
  assert.match(formatRecords([sample], 'gbt7714'), /\[J\/OL\]/)
  assert.match(formatRecords([{ ...sample, doi: '' }], 'gbt7714'), /\[J\]/)
  assert.throws(() => formatRecords([sample], 'unknown'), /不支持/)
})

test('invalid metadata and documents with entity declarations fail cleanly', () => {
  assert.throws(() => parseRecords('<!DOCTYPE x><xml/>', '.xml'), /DTD/)
  assert.throws(() => parseRecords('[bad]', '.json'), /CSL/)
  assert.throws(() => parseRecords('not a record', '.bib'), /有效文献/)
})

// Keep automated checks independent of network availability and mutable publisher metadata.
test('DOI and keyword lookup use different Crossref routes and return a usable PDF address', async t => {
  const row = { DOI: sample.doi, title: [sample.title], issued: { 'date-parts': [[sample.year]] },
    type: 'journal-article', abstract: '<jats:p>Research results</jats:p>',
    link: [{ 'content-type': 'application/pdf', URL: 'https://example.org/full.pdf' }] }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.credentials, 'omit')
    return Response.json({ message: url.includes('?') ? { items: [row] } : row })
  })
  const byDoi = await lookup('https://doi.org/10.1234/test?source=reader')
  assert.equal(byDoi.doi, sample.doi)
  assert.equal(byDoi.summary, 'Research results')
  assert.equal(byDoi.year, 2025)
  assert.equal(byDoi.pdfUrl, 'https://example.org/full.pdf')
  assert.deepEqual(await lookup(sample.title), byDoi)
  assert.ok(calls[0].endsWith('/works/10.1234%2Ftest'))
  assert.equal(new URL(calls[1]).searchParams.get('query.title'), sample.title)
})

test('article pages resolve relative PDF links and arXiv IDs use canonical URLs', async t => {
  const html = '<meta name="citation_title" content="An article"><meta name="citation_author" content="李明">' +
    '<meta name="citation_author" content="Sam Jones"><meta name="citation_pdf_url" content="../full.pdf">' +
    '<meta name="citation_doi" content="10.1234/test"><meta name="citation_date" content="2025-06-09">'
  t.mock.method(globalThis, 'fetch', async () => new Response(html))
  const article = await lookup('https://example.org/docs/page')
  assert.equal(article.title, 'An article')
  assert.equal(article.author, '李明; Sam Jones')
  assert.equal(article.pdfUrl, 'https://example.org/full.pdf')
  assert.equal(article.year, 2025)
  assert.equal((await lookup('arXiv:1706.03762')).pdfUrl, 'https://arxiv.org/pdf/1706.03762')
})

test('JSON-LD graph resolves inline authors and journal without loading the remote context', async t => {
  const data = { '@context': 'https://schema.org/', '@graph': [
    { '@type': 'Person', '@id': '#person', givenName: 'Sam', familyName: 'Jones' },
    { '@type': 'Periodical', '@id': '#journal', name: 'Science' },
    { '@type': 'ScholarlyArticle', headline: sample.title, author: [{ '@id': '#person' }],
      datePublished: '2025-07-07', identifier: { value: 'https://doi.org/10.1234/test' },
      isPartOf: { volumeNumber: 12, issueNumber: 8, isPartOf: { '@id': '#journal' } },
      encoding: { contentUrl: '/full.pdf', encodingFormat: 'application/pdf' } }
  ] }
  const content = '<meta name="og:title" content="Fallback title">' +
    '<script type="application/ld+json">' + JSON.stringify(data) + '</script>'
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response(content))
  const entry = await lookup('https://example.org/test')
  assert.equal(calls.mock.callCount(), 1)
  for (const key of ['title', 'itemType', 'year', 'doi', 'publication', 'volume', 'issue']) {
    assert.equal(entry[key], sample[key], key)
  }
  assert.equal(entry.author, 'Sam Jones')
  assert.equal(entry.pdfUrl, 'https://example.org/full.pdf')
})

test('direct binary PDF links are recognized without downloading a second copy during lookup', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': '20000000'
  } }))
  const entry = await lookup('https://example.org/a%20paper.pdf')
  assert.equal(entry.title, 'a paper')
  assert.equal(entry.pdfUrl, 'https://example.org/a%20paper.pdf')
})

test('Atom feeds may prefix their root and child elements with an XML namespace', async t => {
  const atom = '<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:title>语料</a:title>' +
    '<a:entry><a:title>论文</a:title><a:link rel="alternate" href="/test"/></a:entry></a:feed>'
  t.mock.method(globalThis, 'fetch', async () => new Response(atom))
  const feed = await readFeed('https://example.org/feed')
  assert.equal(feed.title, '语料')
  assert.equal(feed.articles[0].title, '论文')
  assert.equal(feed.articles[0].link, 'https://example.org/test')
})

test('RSS, RDF and Atom feeds normalize identifiers, HTML, dates and relative links', async t => {
  const rss = '<rss><channel><title>Journal</title><item><title>Topic</title><guid>x</guid>' +
    '<dc:creator>李明</dc:creator><link>/one</link><description><![CDATA[<b>Summary</b>]]></description>' +
    '<pubDate>Fri, 02 Jan 2026 15:30:00 GMT</pubDate></item>' +
    '<item><guid>x</guid><title>duplicate</title></item></channel></rss>'
  const atom = '<feed xml:base="https://example.org/book/"><title>Journal</title><entry>' +
    '<title>Topic</title><id>xyz</id><link href="two"/><author><name>Sam</name></author>' +
    '<summary>Second article</summary><updated>2025-01-01T00:00:00Z</updated></entry></feed>'
  const rdf = '<rdf:RDF><channel><title>RDF</title></channel><item rdf:about="abc">' +
    '<title>RDF article</title><link>https://example.org/three</link></item></rdf:RDF>'
  t.mock.method(globalThis, 'fetch', async url => new Response(url.endsWith('rss') ? rss : url.endsWith('rdf') ? rdf : atom))
  const feed = await readFeed('https://example.org/rss')
  assert.equal(feed.title, 'Journal')
  assert.deepEqual(feed.articles, [{ title: 'Topic', guid: 'x', link: 'https://example.org/one',
    author: '李明', date: Date.parse('2026-01-02T15:30Z'), summary: 'Summary' }])
  const entry = (await readFeed('https://example.org/atom')).articles[0]
  assert.equal(entry.author, 'Sam')
  assert.equal(entry.link, 'https://example.org/book/two')
  const [rdfEntry] = (await readFeed('https://example.org/rdf')).articles
  assert.equal(rdfEntry.guid, 'abc')
})

test('unsafe links, invalid files, excessive sizes and redirect loops are rejected', async t => {
  const redirects = { invalid: 'file:///c:/test.pdf', downgrade: 'http://example.org/doc', loop: '/loop' }
  const valid = '%PDF-1.7\n%%EOF'
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    const key = new URL(url).pathname.slice(1)
    if (redirects[key]) return new Response(null, { status: 302, headers: { Location: redirects[key] } })
    if (key === 'big') return new Response('test', { headers: { 'Content-Length': '9999999999' } })
    return new Response(key === 'valid' ? valid : '<html>login</html>')
  })
  await assert.rejects(lookup('file:///c:/paper.pdf'))
  await assert.rejects(downloadPdf('https://name:password@example.org/private'))
  await assert.rejects(readFeed('javascript:foo'))
  assert.equal(mock.mock.callCount(), 0)
  const base = 'https://example.org/'
  await assert.rejects(downloadPdf(base + 'invalid'), /重定向/)
  await assert.rejects(downloadPdf(base + 'downgrade'), /重定向/)
  await assert.rejects(downloadPdf(base + 'loop'), /次数过多/)
  await assert.rejects(downloadPdf(base + 'big'), /MB/)
  await assert.rejects(downloadPdf(base + 'login'), /PDF/)
  assert.deepEqual(await downloadPdf(base + 'valid'), Buffer.from(valid))
})
