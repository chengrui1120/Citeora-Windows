'use strict'

const { asList, clean, webUrl, xml, record, fromCSL } = require('./citations/metadata.cjs')
const { lookup, downloadPdf, readFeed } = require('./sources.cjs')
const Citation = require('./citations/CitationService.cjs')
const LiteratureItem = require('./citations/LiteratureItem.cjs')
const Bibtex = require('./citations/BibtexParser.cjs')
const Ris = require('./citations/RisParser.cjs')

const STYLES = [
  'bibtex', 'apa', 'mla', 'chicago', 'harvard', 'vancouver', 'ieee', 'acs', 'gbt7714',
  'ris', 'endnote', 'csljson', 'refer', 'refworks', 'mods', 'coins', 'text', 'nature',
  'aip', 'ama', 'chicago-notes', 'gbt-author-date'
]

function formatRecords(items, style) {
  const index = STYLES.indexOf(clean(style).toLowerCase())
  if (index < 0) throw new Error('不支持的引用格式')
  const used = new Set()
  const entries = items.map((source, offset) => {
    const item = Object.assign(new LiteratureItem(), record(source), { id: source.id || offset + 1 })
    if (index === 0) {
      const base = item.bibKey || Citation.makeCiteKey(item)
      item.bibKey = base
      let suffix = 1
      while (used.has(item.bibKey)) {
        const ending = '-' + ++suffix
        item.bibKey = base.slice(0, 128 - ending.length) + ending
      }
      used.add(item.bibKey)
    }
    return item
  })
  return Citation.formatArticles(entries, index)
}

function parseEndNote(text) {
  const $ = xml(text)
  return $('record').toArray().map(node => {
    const row = $(node)
    const get = selector => clean(row.find(selector).first().text())
    const all = selector => row.find(selector).toArray().map(el => clean($(el).text())).filter(Boolean)
    const ref = row.find('ref-type').first()
    const name = clean(ref.attr('name')).toLowerCase()
    const coded = { 1: 'book', 5: 'bookChapter', 9: 'software', 10: 'conferencePaper',
      13: 'misc', 14: 'report', 16: 'webpage', 17: 'journalArticle', 26: 'patent',
      32: 'unclassifiedThesis', 39: 'standard' }
    let itemType = ({ 'conference proceedings': 'conferencePaper', 'computer program': 'software',
      'book section': 'bookChapter', generic: 'misc' })[name] || name || coded[clean(ref.text())]
    if (name === 'thesis') {
      const degree = get('type-of-work, degree')
      itemType = /master|硕士/i.test(degree) ? 'mastersthesis' :
        /doctor|ph\.?\s?d|博士/i.test(degree) ? 'thesis' : 'unclassifiedThesis'
    }
    return {
      itemType, title: get('titles > title') || get('title'),
      author: all('authors > author').join('; '), year: get('year'),
      publication: get('periodical > full-title') || get('secondary-title'),
      doi: get('electronic-resource-num, doi'), volume: get('volume'), issue: get('number'),
      keywords: all('keyword').join('; '), pages: get('pages'), publisher: get('publisher'),
      summary: get('abstract'), place: get('pub-location'), edition: get('edition'),
      conference: get('conference-name'), accessDate: get('access-date'),
      link: all('urls url').find(url => webUrl(url))
    }
  })
}

// EndNote on Windows can produce UTF-16; legacy Chinese citation sites often use GBK.
// Reject broken input instead of silently committing replacement characters to the library.
function decodeBibliography(buffer) {
  if (!(buffer instanceof Uint8Array) || buffer.byteLength > 32 * 1024 * 1024) {
    throw new Error('文献文件须为不超过 32 MB 的文本')
  }
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const prefix = bytes.subarray(0, 512).toString('latin1')
  let encoding = ''
  if (prefix.startsWith('\xef\xbb\xbf')) encoding = 'utf-8'
  else if (prefix.startsWith('\xff\xfe')) encoding = 'utf-16le'
  else if (prefix.startsWith('\xfe\xff')) encoding = 'utf-16be'
  else if (prefix.includes('\0')) {
    let even = 0, odd = 0
    for (let i = 0; i < prefix.length; i++) {
      if (!bytes[i]) {
        if (i % 2) odd++
        else even++
      }
    }
    if (odd >= 3 && odd > even * 2) encoding = 'utf-16le'
    else if (even >= 3 && even > odd * 2) encoding = 'utf-16be'
  } else {
    encoding = prefix.match(/^\s*<\?xml\b[^>]*\bencoding\s*=\s*['"]([\w-]+)['"]/i)?.[1] || ''
  }
  for (const name of encoding ? [encoding] : ['utf-8', 'gb18030']) {
    try {
      const text = new TextDecoder(name, { fatal: true }).decode(bytes)
      if (!text.includes('\0')) return text
    } catch { /* Try the remaining encodings only for undeclared files. */ }
  }
  throw new Error('无法识别文献文件编码，请另存为 UTF-8 文本后再导入')
}

function parseRecords(text, ext) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 32 * 1024 * 1024) {
    throw new Error('文献文件须为不超过 32 MB 的文本')
  }
  const source = text.trim().replace(/\r\n?/g, '\n')
  let rows
  switch (ext.toLowerCase()) {
    case '.bibtex':
    case '.bib': rows = Bibtex.parseMultiple(source); break
    case '.ris':
      rows = Ris.parse(source.replace(/^([A-Z][A-Z0-9])[ \t]{1,4}-[ \t]*/gm, '$1  - ')).map(Ris.toLiteratureItem)
      break
    case '.json': {
      let data
      try { data = JSON.parse(source) } catch { throw new Error('无法解析 CSL JSON，请检查文件格式') }
      rows = asList(data?.items || data).filter(v => v && typeof v === 'object').map(fromCSL)
      break
    }
    case '.xml': rows = parseEndNote(source); break
    default: throw new Error('不支持的文献文件格式')
  }
  const entries = rows.map(record).filter(entry => entry.title)
  if (!entries.length) throw new Error('文件中未找到带标题的有效文献')
  return entries
}

module.exports = { decodeBibliography, parseRecords, formatRecords, lookup, downloadPdf, readFeed }
