'use strict'

const { load } = require('cheerio/slim')
const LiteratureItem = require('./LiteratureItem.cjs')

const FIELDS = [
  'itemType', 'title', 'author', 'publication', 'doi', 'bibKey', 'keywords', 'summary',
  'volume', 'issue', 'pages', 'publisher', 'conference', 'place', 'edition', 'accessDate', 'link'
]
const asList = v => v == null ? [] : Array.isArray(v) ? v : [v]
const clean = v => (typeof v === 'string' || typeof v === 'number')
  ? String(v).replace(/[\s\u0000]+/g, ' ').trim() : ''
const first = v => clean(asList(v)[0])
const yearOf = v => Number(clean(v).match(/(?<!\d)\d{4}(?!\d)/)?.[0]) || 0
const doiOf = v => clean(v).replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)+/i, '')
const titleAndText = input => {
  const value = first(input)
  if (!/[<&]/.test(value)) return value
  const $ = load(value, {}, false)
  $('script,style,iframe').remove()
  $('p,br,div,jats\\:p').after(' ')
  return clean($.root().text())
}
function webUrl(input, base) {
  if (!clean(input)) return ''
  try {
    const u = new URL(clean(input), base)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return ''
    return u.href
  } catch {
    return ''
  }
}

function record(input) {
  const result = Object.fromEntries(FIELDS.map(key => [key, clean(input[key])]))
  result.year = yearOf(input.year)
  result.doi = doiOf(result.doi)
  result.link = webUrl(result.link) || (result.doi ? webUrl('https://doi.org/' + result.doi) : '')
  result.itemType = LiteratureItem.canonicalType(result.itemType) || 'journalArticle'
  result.bibKeyLocked = LiteratureItem.validBibKey(result.bibKey)
  if (!result.bibKeyLocked) result.bibKey = ''
  const pdf = webUrl(input.pdfUrl)
  if (pdf) result.pdfUrl = pdf
  if (Array.isArray(input.tags)) result.tags = input.tags.map(clean).filter(Boolean)
  return result
}

// Crossref works and CSL-JSON both use date-parts and structured personal names.
function fromCSL(v) {
  const type = {
    'article-journal': 'journalArticle', 'journal-article': 'journalArticle',
    'proceedings-article': 'conferencePaper', 'paper-conference': 'conferencePaper',
    'book-chapter': 'bookChapter', chapter: 'bookChapter', 'posted-content': 'preprint',
    'report-component': 'report', 'monograph': 'book', 'reference-entry': 'bookChapter'
  }[v.type]
  let itemType = typeof type === 'string' ? type : first(v.itemType || v.type)
  if (/^preprint$/i.test(v.genre)) itemType = 'preprint'
  if (itemType === 'thesis') itemType = /master|硕士/i.test(v.genre) ? 'mastersthesis' :
    /doctor|ph\.?\s?d|博士/i.test(v.genre) ? 'thesis' : 'unclassifiedThesis'
  const date = v.issued || v.published || v['published-print'] || v['published-online'] || v.created
  const author = asList(v.author || v.editor).map(person => {
    if (!person || typeof person !== 'object') return clean(person)
    const literal = clean(person.literal || person.name)
    if (literal) return literal
    if (/^\p{Script=Han}+$/u.test(clean(person.family) + clean(person.given))) {
      return clean(person.family) + clean(person.given)
    }
    return [
      person.given, person['non-dropping-particle'], person.family, person.suffix
    ].map(clean).filter(Boolean).join(' ')
  }).filter(Boolean).join('; ')
  const pdfLink = asList(v.link).find(entry => entry?.['content-type'] === 'application/pdf')
  return {
    itemType, author, title: titleAndText(v.title),
    year: date?.['date-parts']?.[0]?.[0] || date?.raw || date?.literal || v.year || date,
    publication: first(v['container-title'] || v['container-title-short'] || v.publication),
    doi: v.DOI || v.doi, volume: v.volume, issue: v.issue || v['journal-issue']?.issue,
    summary: titleAndText(v.abstract || v.summary), pages: v.page || v.pages || v['article-number'],
    publisher: v.publisher, conference: first(v['event-title'] || v.event?.name || v.event),
    place: v['publisher-place'] || v['event-place'] || v.place, edition: v.edition || v.version,
    accessDate: v.accessed?.literal || v.accessed?.raw || v.accessed?.['date-parts']?.[0]?.join?.('-'),
    keywords: asList(v.keyword || v.keywords || v.subject).map(clean).filter(Boolean).join('; '),
    link: v.URL || v.url || v.link, pdfUrl: pdfLink?.URL, tags: v.tags,
    bibKey: v['citation-key'] || v.bibKey || (typeof v.id === 'string' ? v.id : '')
  }
}

function xml(text) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('XML 含有不支持的 DTD 或实体声明')
  return load(text, { xml: true })
}
module.exports = { asList, clean, titleAndText, webUrl, xml, record, fromCSL, yearOf, doiOf }
