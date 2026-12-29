'use strict'

const { load } = require('cheerio/slim')
const {
  asList, clean, titleAndText, webUrl, xml, record, fromCSL, yearOf, doiOf
} = require('./citations/metadata.cjs')

const MB = 1024 * 1024
const CROSSREF = 'https://api.crossref.org/works'
const DOI = /^10\.\d{4,9}\/\S+$/i
const ARXIV = /^(?:\d{4}\.\d{4,5}|[a-z][a-z.-]+\/\d{7})(?:v\d+)?$/i
const acceptable = {
  page: 'text/html, application/xhtml+xml, application/pdf;q=0.9, */*;q=0.1',
  feed: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.1',
  pdf: 'application/pdf, application/octet-stream, */*;q=0.1',
  json: 'application/json',
  csl: 'application/vnd.citationstyles.csl+json'
}

// Timeouts and byte limits apply across the entire redirect chain and to decompressed bytes.
async function request(input, kind) {
  let url = webUrl(input)
  if (!url) throw new Error('只支持不含登录信息的 HTTP 或 HTTPS 链接')
  const maxMB = kind === 'pdf' ? 150 : 8
  const limit = maxMB * MB
  const signal = AbortSignal.timeout(kind === 'pdf' ? 90000 : 18000)
  try {
    for (let hop = 0; hop <= 5; hop++) {
      const response = await fetch(url, {
        redirect: 'manual', credentials: 'omit', signal,
        headers: { Accept: acceptable[kind], 'User-Agent': 'Citeora/1.0 (Windows; reference manager)' }
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (![301, 302, 303, 307, 308].includes(response.status)) {
          throw new Error('服务器返回 HTTP ' + response.status)
        }
        const next = webUrl(response.headers.get('location'), url)
        if (!next || (url.startsWith('https:') && !next.startsWith('https:'))) {
          throw new Error('已阻止无效或不安全的重定向')
        }
        url = next
        continue
      }
      const mime = response.headers.get('content-type') || ''
      if (kind === 'page' && (/^application\/pdf\b/i.test(mime) ||
          (/^application\/octet-stream\b/i.test(mime) && /\.pdf$/i.test(new URL(url).pathname)))) {
        await response.body?.cancel()
        return { url, pdf: true }
      }
      const tooBig = new Error('下载内容不能超过 ' + maxMB + ' MB')
      if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel()
        throw tooBig
      }
      if (!response.body) throw new Error('服务器返回空内容')
      const chunks = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.byteLength
        if (size > limit) throw tooBig
        chunks.push(chunk)
      }
      if (!size) throw new Error('服务器返回空内容')
      const bytes = Buffer.concat(chunks, size)
      if (kind === 'pdf') return { url, bytes }
      const start = bytes.subarray(0, 1024).toString('latin1')
      if (kind === 'page' && start.startsWith('%PDF-')) return { url, pdf: true }
      const encoding = mime.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ||
        start.match(/(?:<\?xml.*?encoding|<meta[^>]*?charset)\s*=\s*["']?([\w-]+)/i)?.[1]
      let text
      try { text = new TextDecoder(encoding || 'utf-8').decode(bytes) }
      catch { text = bytes.toString('utf8') }
      return { url, text }
    }
    throw new Error('链接重定向次数过多')
  } catch (error) {
    if (signal.aborted) throw new Error('请求超时，请稍后重试')
    if (error instanceof TypeError) throw new Error('无法连接服务器，请检查网络或链接')
    throw error
  }
}

async function downloadPdf(input) {
  const { bytes } = await request(input, 'pdf')
  if (!/^%PDF-\d\.\d/.test(bytes.subarray(0, 16).toString('latin1')) ||
      !bytes.subarray(-4096).includes('%%EOF')) {
    throw new Error('下载内容不是完整的 PDF，网站可能需要登录')
  }
  return bytes
}

function feedArticle($, node, base, atom) {
  const row = $(node)
  const get = selector => clean(row.children(selector).first().text())
  const link = atom
    ? row.children('link[rel="alternate"], link:not([rel])').first().attr('href')
    : get('link')
  const guid = get(atom ? 'id' : 'guid') || row.attr('rdf:about')
  const url = webUrl(link, base) || webUrl(guid)
  const title = titleAndText(get('title'))
  const summary = titleAndText(get('content\\:encoded') || get('content') || get('description') || get('summary'))
  const date = Date.parse(get('published') || get('pubDate') || get('dc\\:date') || get('updated')) || 0
  const author = row.children('author, dc\\:creator').toArray().map(el => {
    const value = $(el)
    return clean(value.children('name').first().text() || value.text())
  }).filter(Boolean).join('; ')
  return { title: title || summary.slice(0, 120) || url, link: url, summary, author, date,
    guid: guid || url || (date + ':' + title + ':' + summary.slice(0, 100)) }
}

async function readFeed(input) {
  const { text, url } = await request(input, 'feed')
  // The network byte limit alone does not bound the size of a DOM with
  // hundreds of thousands of tiny tags. Reject it before building that DOM.
  let tags=0
  for(let i=text.indexOf('<');i>=0;i=text.indexOf('<',i+1)){
    if(++tags>120000)throw new Error('订阅内容过多，请选择较小的订阅源')
  }
  const $ = xml(text)
  const root = $.root().children().first()
  const prefix = root.get(0)?.name?.match(/^([\w.-]+:)feed$/)?.[1]
  if (prefix) {
    // Atom may be the default namespace or use a feed-specific prefix.
    $('*').each((_, node) => {
      if (node.name?.startsWith(prefix)) node.name = node.name.slice(prefix.length)
    })
  }
  let atom = false
  let channel, rows
  switch (root.prop('tagName')?.toLowerCase()) {
    case 'feed':
      atom = true
      channel = root
      rows = root.children('entry')
      break
    case 'rss':
      channel = root.children('channel')
      rows = channel.children('item')
      break
    case 'rdf:rdf':
      channel = root.children('channel')
      rows = root.children('item')
      break
    default: throw new Error('未识别到 RSS 或 Atom 订阅源')
  }
  if (!channel.length) throw new Error('订阅源缺少频道信息')
  const title = titleAndText(channel.children('title').first().text()) || new URL(url).hostname
  const base = webUrl(channel.attr('xml:base'), url) || url
  const seen = new Set()
  const articles = []
  for (const row of rows.toArray()) {
    const entry = feedArticle($, row, webUrl($(row).attr('xml:base'), base) || base, atom)
    if (!entry.title || seen.has(entry.guid)) continue
    seen.add(entry.guid)
    articles.push(entry)
  }
  return { title, articles }
}

async function crossref(key, byDoi) {
  const target = byDoi ? CROSSREF + '/' + encodeURIComponent(key) :
    CROSSREF + '?rows=1&query.title=' + encodeURIComponent(key)
  let result
  try {
    const { text } = await request(target, 'json')
    const message = JSON.parse(text).message
    result = byDoi ? message : message?.items?.[0]
  } catch (error) {
    if (!byDoi || !/HTTP 404/.test(error.message)) throw error
    // A DOI registered with another agency may still resolve through content negotiation.
    const { text } = await request('https://doi.org/' + key, 'csl')
    result = JSON.parse(text)
  }
  if (!result) throw new Error('未检索到匹配文献')
  const metadata = record(fromCSL(result))
  if (!metadata.title) throw new Error('文献缺少标题，请尝试手动添加')
  return metadata
}

// Parse inline schema.org metadata as data only. Never visit a remote @context.
function linkedMetadata($) {
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    const raw = $(script).text()
    if (raw.length > MB) continue
    let blocks
    try { blocks = asList(JSON.parse(raw)) } catch { continue }
    const records = blocks.flatMap(b => [b, ...asList(b?.['@graph']), ...asList(b?.mainEntity)])
    const types = value => asList(value?.['@type']).map(t => clean(t).split('/').at(-1))
    const findType = type => records.find(r => types(r).includes(type) && (r?.headline || r?.name))
    const article = findType('ScholarlyArticle') || findType('MedicalScholarlyArticle') ||
      findType('Article') || findType('Report') || findType('Book') || findType('NewsArticle')
    if (!article) continue
    const named = name => clean(name?.name || name) ||
      [name?.givenName, name?.familyName].map(clean).filter(Boolean).join(' ')
    const references = new Map(records.filter(r => r?.['@id']).map(r => [r['@id'], r]))
    const resolve = node => references.get(node?.['@id']) || node
    let part = asList(article.isPartOf)[0]
    let volume = article.volumeNumber, issue = article.issueNumber, publication
    for (let i = 0; i < 5 && part; i++) {
      const parent = resolve(part)
      volume ||= parent.volumeNumber
      issue ||= parent.issueNumber
      publication = named(parent) || publication
      part = asList(parent.isPartOf)[0]
    }
    const doi = [...asList(article.identifier), article.sameAs, article['@id']]
      .map(x => doiOf(x?.value || x?.['@id'] || x)).find(value => DOI.test(value))
    const files = [...asList(article.encoding), ...asList(article.associatedMedia), article]
    const pdf = files.find(file => file?.contentUrl &&
      (file.encodingFormat === 'application/pdf' || /\.pdf(?:$|[?#])/i.test(file.contentUrl)))
    return {
      title: titleAndText(article.headline || article.name), doi, publication, volume, issue,
      itemType: types(article).includes('Book') ? 'book' : types(article).includes('Report') ? 'report' :
        types(article).includes('NewsArticle') ? 'webpage' : 'journalArticle',
      author: asList(article.author || article.creator).map(a => named(resolve(a))).filter(Boolean).join('; '),
      publisher: named(resolve(article.publisher)), year: yearOf(article.datePublished || article.dateCreated),
      summary: titleAndText(article.abstract || article.description),
      keywords: asList(article.keywords).map(named).filter(Boolean).join('; '),
      pages: article.pagination || [article.pageStart, article.pageEnd].filter(Boolean).join('-'),
      pdf: pdf?.contentUrl
    }
  }
  return {}
}

function extractPage(text, url) {
  const $ = load(text)
  const linked = linkedMetadata($)
  const meta = new Map()
  $('meta[content]').each((_, el) => {
    const name = clean($(el).attr('name') || $(el).attr('property')).toLowerCase()
    const value = clean($(el).attr('content'))
    if (name && value) {
      if (!meta.has(name)) meta.set(name, [])
      meta.get(name).push(value)
    }
  })
  const all = (...keys) => keys.map(k => meta.get(k)).find(values => values?.length) || []
  const one = (...keys) => all(...keys)[0] || ''
  const doi = all('citation_doi', 'dc.identifier.doi', 'prism.doi', 'dc.identifier')
    .map(doiOf).find(value => DOI.test(value)) || linked.doi
  const first = one('citation_firstpage', 'prism.startingpage')
  const last = one('citation_lastpage', 'prism.endingpage')
  const publication = one('citation_journal_title', 'prism.publicationname', 'citation_conference_title') || linked.publication
  const conference = one('citation_conference_title')
  const pdf = one('citation_pdf_url', 'eprints.document_url') || linked.pdf ||
    $('link[type="application/pdf"], a[type="application/pdf"], a[href$=".pdf"], a[href*=".pdf?"]').first().attr('href')
  const base = webUrl($('base[href]').first().attr('href'), url) || url
  const title = one('citation_title', 'dc.title') || linked.title ||
    one('og:title', 'twitter:title') || $('h1').first().text() || $('title').first().text()
  if (!clean(title) || /^(?:just a moment|access denied|captcha|please verify|安全验证)/i.test(clean(title))) {
    throw new Error('网页未提供可读取的文献标题，请尝试 DOI 或手动添加')
  }
  return record({
    itemType: conference ? 'conferencePaper' : linked.itemType || (publication || doi ? 'journalArticle' : 'webpage'),
    title, publication, conference, doi, link: url,
    author: all('citation_author', 'dc.creator', 'citation_authors').join('; ') || linked.author || all('author').join('; '),
    publisher: one('citation_publisher', 'dc.publisher') || linked.publisher,
    summary: titleAndText(one('citation_abstract', 'dc.description')) || linked.summary ||
      titleAndText(one('description', 'og:description')),
    keywords: all('citation_keywords', 'keywords', 'dc.subject').join('; ') || linked.keywords,
    year: yearOf(one('citation_publication_date', 'citation_date', 'dc.date', 'article:published_time')) || linked.year,
    volume: one('citation_volume', 'prism.volume') || linked.volume,
    issue: one('citation_issue', 'prism.number') || linked.issue,
    pages: [first, last].filter(Boolean).join('-') || linked.pages, pdfUrl: webUrl(pdf, base)
  })
}

async function arxiv(id) {
  const link = 'https://arxiv.org/abs/' + id
  const { text, url } = await request(link, 'page')
  const result = extractPage(text, url)
  result.itemType = 'preprint'
  result.publication = result.publication || 'arXiv'
  result.pdfUrl = 'https://arxiv.org/pdf/' + id
  result.link = link
  return result
}

async function lookup(input) {
  const query = clean(input)
  if (!query || query.length > 8192) throw new Error('请输入有效的 DOI、标题、arXiv 编号或网址')
  const id = query.replace(/^arxiv\s*:\s*/i, '')
  if (ARXIV.test(id)) return arxiv(id)
  const url = webUrl(query)
  if (!url) {
    const doi = doiOf(query)
    if (DOI.test(doi)) return crossref(doi, true)
    if (/^(?:[a-z][\w+.-]*:\/\/|[a-z]:[\\/]|\\\\)/i.test(query) ||
        /^(?:file|javascript|data|https?|mailto|tel|doi|arxiv):/i.test(query)) {
      throw new Error('请检查网址、DOI 或 arXiv 编号')
    }
    return crossref(query, false)
  }
  const u = new URL(url)
  if (/^(?:dx\.)?doi\.org$/i.test(u.hostname)) {
    const doi = decodeURIComponent(u.pathname.slice(1))
    if (DOI.test(doi)) return crossref(doi, true)
  }
  if (/^(?:www\.|export\.)?arxiv\.org$/i.test(u.hostname)) {
    const key = u.pathname.replace(/^\/(?:abs|pdf|html)\//, '').replace(/\.pdf$/i, '')
    if (ARXIV.test(key)) return arxiv(key)
  }
  const page = await request(url, 'page')
  if (page.pdf) {
    let name = new URL(page.url).pathname.split('/').at(-1) || ''
    try { name = decodeURIComponent(name) } catch { /* Preserve non-UTF8 filenames. */ }
    return record({ title: name.replace(/\.pdf$/i, '') || 'PDF 文献', link: url, pdfUrl: page.url })
  }
  return extractPage(page.text, page.url)
}

module.exports = { lookup, readFeed, downloadPdf }
