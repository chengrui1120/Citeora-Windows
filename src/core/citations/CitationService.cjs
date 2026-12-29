'use strict'
// Ported from Citeora 2.5.1, services/CitationService.ets (AGPL-3.0).
const LiteratureItem = require('./LiteratureItem.cjs')
const AuthorName = require('./AuthorName.cjs')
const abbreviations = new Map(Object.entries(require('./journal_abbreviations.json').abbreviations).map(([k,v]) => [k.toLowerCase(),v]))

/**
 * CitationService — Complete citation formatting service.
 *
 * Two categories of formatters:
 * A) Bibliographic Data Serializers (BibTeX, RIS, EndNote XML) — structured data export
 * B) Formatted Bibliography Formatters (APA, MLA, Chicago, Harvard, Vancouver, IEEE, ACS, GB/T) — prose output
 *
 * Each formatter properly dispatches on itemType and uses AuthorName for
 * structured author formatting.
 */
class CitationService {
  static doi(value) {
    return value.trim().replace(/^(?:(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)\s*)+/i, '')
  }

  static citationType(article) {
    const kind = LiteratureItem.canonicalType(article.itemType)
    if (kind === 'mastersthesis' || kind === 'unclassifiedThesis') return 'thesis'
    return kind === 'online' ? 'webpage' : kind
  }

  static sentence(value, punctuation = '.') {
    const prose = value.trimEnd()
    if (punctuation === ',' && prose.endsWith(',')) return prose
    return prose.length === 0 || /[.?!\u3002\uff01\uff1f]["'\u2019\u201d]?$/.test(prose) ? prose : prose + punctuation
  }

  // Only use on prose ending with an optional field separator. Never
  // rewrite punctuation inside titles, identifiers or serialized records.
  static finishOptionalFields(value) {
    return /[,;]$/.test(value) ? CitationService.sentence(value.slice(0, -1).trim()) : value
  }

  static joinSentences(parts) {
    const sentences = []
    for (let i = 0; i < parts.length; i++) {
      const value = parts[i].trim()
      if (value.length > 0) sentences.push(CitationService.sentence(value))
    }
    return sentences.join(' ')
  }

  static volumeIssue(article) {
    return article.volume + (article.issue.length > 0 ? '(' + article.issue + ')' : '')
  }


  // ════════════════════════════════════════════════════════════
  //  A) BIBLIOGRAPHIC DATA SERIALIZERS
  // ════════════════════════════════════════════════════════════

  // ── BibTeX ──────────────────────────────────────────────
  static toBibtex(article, useAbbrev = false) {
    const key = article.bibKey && LiteratureItem.validBibKey(article.bibKey) ?
      article.bibKey : CitationService.makeCiteKey(article)
    const lines = []
    const kind = LiteratureItem.canonicalType(article.itemType)
    const entryType = kind === 'mastersthesis' || kind === 'online' ? kind :
      kind === 'unclassifiedThesis' ? 'thesis' : CitationService.bibtexEntryType(kind)
    lines.push('@' + entryType + '{' + key + ',')

    // Author
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      const authorStr = CitationService.formatAuthorListBibtex(authors)
      lines.push('  author = {' + authorStr + '},')
    }

    // Title — always wrap in double braces for case protection
    if (article.title.length > 0) {
      lines.push('  title = {{' + CitationService.escapeBibtex(article.title) + '}},')
    }

    if (article.place) lines.push('  address = {' + CitationService.escapeBibtex(article.place) + '},')
    if (article.edition) lines.push('  edition = {' + CitationService.escapeBibtex(article.edition) + '},')
    if (article.accessDate) lines.push('  urldate = {' + CitationService.escapeBibtex(article.accessDate) + '},')

    // Booktitle or Journal depending on type
    if (CitationService.citationType(article) === 'conferencePaper' || CitationService.citationType(article) === 'bookChapter') {
      const booktitle = article.publication || article.conference
      if (booktitle.length > 0) {
        lines.push('  booktitle = {' + CitationService.escapeBibtex(booktitle) + '},')
      }
      if (CitationService.citationType(article) === 'conferencePaper' && article.conference && article.conference !== booktitle) {
        lines.push('  eventtitle = {' + CitationService.escapeBibtex(article.conference) + '},')
      }
    } else if (CitationService.citationType(article) === 'patent' || CitationService.citationType(article) === 'standard') {
      if (article.publication) {
        lines.push('  number = {' + CitationService.escapeBibtex(article.publication) + '},')
      }
    } else if (CitationService.citationType(article) === 'book' || CitationService.citationType(article) === 'thesis') {
      // Book doesn't have journal
    } else {
      if (article.publication.length > 0) {
        const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
        lines.push('  journal = {' + CitationService.escapeBibtex(journalName) + '},')
      }
    }

    if (article.year > 0) {
      lines.push('  year = {' + article.year.toString() + '},')
    }
    if (article.volume.length > 0) {
      lines.push('  volume = {' + CitationService.escapeBibtex(article.volume) + '},')
    }
    if (article.issue.length > 0 && !(article.publication && ['patent', 'standard'].includes(entryType))) {
      lines.push('  number = {' + CitationService.escapeBibtex(article.issue) + '},')
    }
    if (article.pages.length > 0) {
      lines.push('  pages = {' + CitationService.escapeBibtex(CitationService.bibtexPages(article.pages)) + '},')
    }
    if (article.publisher.length > 0) {
      lines.push('  publisher = {' + CitationService.escapeBibtex(article.publisher) + '},')
    }
    if (CitationService.citationType(article) === 'thesis') {
      const school = article.publisher.length > 0 ? article.publisher : article.publication
      if (school.length > 0) {
        lines.push('  school = {' + CitationService.escapeBibtex(school) + '},')
      }
      const thesisType = kind === 'mastersthesis' ? "Master's thesis" :
        kind === 'unclassifiedThesis' ? 'Thesis' : 'Ph.D. thesis'
      lines.push('  type = {' + thesisType + '},')
    }
    if (CitationService.citationType(article) === 'report') {
      const institution = article.publisher.length > 0 ? article.publisher : article.publication
      if (institution.length > 0) {
        lines.push('  institution = {' + CitationService.escapeBibtex(institution) + '},')
      }
    }
    if (article.doi.length > 0) {
      lines.push('  doi = {' + CitationService.escapeBibtex(CitationService.doi(article.doi), true) + '},')
    }
    if (article.link.length > 0) {
      lines.push('  url = {' + CitationService.escapeBibtex(article.link, true) + '},')
    }
    if (article.keywords.length > 0) {
      lines.push('  keywords = {' + CitationService.escapeBibtex(article.keywords) + '},')
    }
    if (article.summary.length > 0) {
      lines.push('  abstract = {' + CitationService.escapeBibtex(article.summary) + '},')
    }
    lines.push('}')
    return lines.join('\n')
  }

  // ── RIS ─────────────────────────────────────────────────
  static toRis(article, useAbbrev = false) {
    const lines = []
    const ty = CitationService.risType(CitationService.citationType(article))
    lines.push('TY  - ' + ty)
    if (article.place) lines.push('CY  - ' + article.place)
    if (article.edition) lines.push('ET  - ' + article.edition)
    if (article.accessDate) lines.push('Y2  - ' + article.accessDate)
    if (LiteratureItem.canonicalType(article.itemType) === 'mastersthesis') lines.push("M3  - Master's thesis")
    else if (LiteratureItem.canonicalType(article.itemType) === 'thesis') lines.push('M3  - Ph.D. thesis')

    // Authors — each as separate AU line
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i]
        const formatted = a.formatMla() // "Family, Given"
        lines.push('AU  - ' + formatted)
      }
    }

    if (article.title.length > 0) {
      lines.push('TI  - ' + article.title)
    }
    if (article.publication.length > 0) {
      if (CitationService.citationType(article) === 'book') {
        lines.push('T2  - ' + article.publication) // Book series title
      } else if (CitationService.citationType(article) === 'conferencePaper') {
        lines.push('T2  - ' + article.publication)
        if (article.conference && article.conference !== article.publication) lines.push('T3  - ' + article.conference)
      } else {
        const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
        lines.push('JO  - ' + journalName)
        if (useAbbrev && journalName !== article.publication) {
          lines.push('JF  - ' + article.publication)
        }
      }
    } else if (article.conference.length > 0 && CitationService.citationType(article) === 'conferencePaper') {
      // Conference name exists but publication is empty
      lines.push('T2  - ' + article.conference)
    }
    if (article.year > 0) {
      lines.push('PY  - ' + article.year.toString())
    }
    if (article.volume.length > 0) {
      lines.push('VL  - ' + article.volume)
    }
    if (article.issue.length > 0) {
      lines.push('IS  - ' + article.issue)
    }
    // Pages: split on "-" to SP and EP
    if (article.pages.length > 0) {
      const pagesParts = article.pages.split('-')
      if (pagesParts.length >= 2) {
        const sp = pagesParts[0].trim()
        const ep = pagesParts[pagesParts.length - 1].trim()
        if (sp.length > 0) {
          lines.push('SP  - ' + sp)
        }
        if (ep.length > 0) {
          lines.push('EP  - ' + ep)
        }
      } else {
        lines.push('SP  - ' + article.pages)
      }
    }
    if (article.publisher.length > 0) {
      lines.push('PB  - ' + article.publisher)
    }
    if (article.doi.length > 0) {
      lines.push('DO  - ' + CitationService.doi(article.doi))
    }
    if (article.keywords.length > 0) {
      const kws = article.keywords.split(new RegExp('[;,]'))
      for (let i = 0; i < kws.length; i++) {
        const kw = kws[i].trim()
        if (kw.length > 0) {
          lines.push('KW  - ' + kw)
        }
      }
    }
    if (article.summary.length > 0) {
      lines.push('AB  - ' + article.summary)
    }
    if (article.link.length > 0) {
      lines.push('UR  - ' + article.link)
    }
    lines.push('ER  - ')
    return lines.map((line) => line.replace(/[\r\n]+/g, ' ')).join('\r\n')
  }

  // ── EndNote XML ─────────────────────────────────────────
  static toEndnoteXml(article, useAbbrev = false) {
    const refType = CitationService.endnoteRefType(CitationService.citationType(article))
    const refNum = CitationService.endnoteRefNum(CitationService.citationType(article))
    const lines = []
    lines.push('    <record>')
    lines.push('      <ref-type name="' + refType + '">' + refNum + '</ref-type>')
    if (LiteratureItem.canonicalType(article.itemType) === 'mastersthesis') lines.push("      <type-of-work>Master's thesis</type-of-work>")
    else if (LiteratureItem.canonicalType(article.itemType) === 'thesis') lines.push('      <type-of-work>Ph.D. thesis</type-of-work>')
    else if (LiteratureItem.canonicalType(article.itemType) === 'bookChapter') lines.push('      <type-of-work>Book Chapter</type-of-work>')

    if (article.place) lines.push('      <pub-location>' + CitationService.escapeXml(article.place) + '</pub-location>')
    if (article.edition) lines.push('      <edition>' + CitationService.escapeXml(article.edition) + '</edition>')
    if (article.accessDate) lines.push('      <access-date>' + CitationService.escapeXml(article.accessDate) + '</access-date>')

    // Authors in <contributors><authors><author> structure
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      if (authors.length > 0) {
        lines.push('      <contributors>')
        lines.push('        <authors>')
        for (let i = 0; i < authors.length; i++) {
          const a = authors[i]
          lines.push('          <author>' + CitationService.escapeXml(a.formatMla()) + '</author>')
        }
        lines.push('        </authors>')
        lines.push('      </contributors>')
      }
    }

    lines.push('      <titles>')
    if (article.title.length > 0) {
      lines.push('        <title>' + CitationService.escapeXml(article.title) + '</title>')
    }
    const category = CitationService.citationType(article)
    const secondary = category === 'conferencePaper' ? article.publication || article.conference :
      (category === 'bookChapter' || category === 'book' ? article.publication : '')
    if (secondary) lines.push('        <secondary-title>' + CitationService.escapeXml(secondary) + '</secondary-title>')
    lines.push('      </titles>')
    if (category === 'conferencePaper' && article.conference) {
      lines.push('      <conference-name>' + CitationService.escapeXml(article.conference) + '</conference-name>')
    }
    if (!secondary) {
      if (article.publication.length > 0) {
        const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
        lines.push('      <periodical><full-title>' + CitationService.escapeXml(journalName) + '</full-title></periodical>')
        if (useAbbrev && journalName !== article.publication) {
          lines.push('      <alt-periodical><full-title>' + CitationService.escapeXml(article.publication) + '</full-title></alt-periodical>')
        }
      }
    }

    if (article.volume.length > 0) {
      lines.push('      <volume>' + CitationService.escapeXml(article.volume) + '</volume>')
    }
    if (article.issue.length > 0) {
      lines.push('      <number>' + CitationService.escapeXml(article.issue) + '</number>')
    }
    if (article.pages.length > 0) {
      lines.push('      <pages>' + CitationService.escapeXml(article.pages) + '</pages>')
    }
    if (article.year > 0) {
      lines.push('      <dates><year>' + article.year.toString() + '</year></dates>')
    }
    if (article.publisher.length > 0) {
      lines.push('      <publisher>' + CitationService.escapeXml(article.publisher) + '</publisher>')
    }
    if (article.doi.length > 0) {
      lines.push('      <electronic-resource-num>' + CitationService.escapeXml(CitationService.doi(article.doi)) +
        '</electronic-resource-num>')
    }
    if (article.keywords.length > 0) {
      lines.push('      <keywords>')
      const kws = article.keywords.split(new RegExp('[;,]'))
      for (let i = 0; i < kws.length; i++) {
        const kw = kws[i].trim()
        if (kw.length > 0) {
          lines.push('        <keyword>' + CitationService.escapeXml(kw) + '</keyword>')
        }
      }
      lines.push('      </keywords>')
    }
    if (article.summary.length > 0) {
      lines.push('      <abstract>' + CitationService.escapeXml(article.summary) + '</abstract>')
    }
    if (article.link.length > 0) {
      lines.push('      <urls><web-urls><url>' + CitationService.escapeXml(article.link) + '</url></web-urls></urls>')
    }
    lines.push('    </record>')
    return lines.join('\n')
  }

  // ── CSL JSON ──────────────────────────────────────────────
  // Keep the original CSL identifiers when unique. When several works have the
  // same author/year/title prefix, qualify *all* of them by stable library ID.
  // Reserve the original names first so a generated suffix cannot alias one.
  static cslIds(articles) {
    const names = articles.map((item) => CitationService.makeCiteKey(item))
    const used = new Set()
    const repeated = new Set()
    for (const name of names) {
      if (used.has(name)) repeated.add(name)
      used.add(name)
    }
    for (let i = 0; i < names.length; i++) {
      if (!repeated.has(names[i])) continue
      const base = names[i] + '-' + (articles[i].id > 0 ? articles[i].id : i + 1).toString()
      let id = base
      if (used.has(id)) id += '-' + (i + 1).toString()
      while (used.has(id)) id += '-'
      names[i] = id
      used.add(id)
    }
    return names
  }

  static toCslJson(article, useAbbrev = false, id = '') {
    const cslId = id || CitationService.makeCiteKey(article)
    const fields = []

    fields.push('  "type": "' + CitationService.cslType(CitationService.citationType(article)) + '"')
    fields.push('  "id": "' + CitationService.escapeJson(cslId) + '"')
    if (CitationService.citationType(article) === 'preprint') fields.push('  "genre": "Preprint"')
    if (LiteratureItem.canonicalType(article.itemType) === 'mastersthesis') fields.push('  "genre": "Master\'s thesis"')
    else if (LiteratureItem.canonicalType(article.itemType) === 'thesis') fields.push('  "genre": "Ph.D. thesis"')
    if (article.place) fields.push('  "publisher-place": "' + CitationService.escapeJson(article.place) + '"')
    if (article.edition) fields.push('  "edition": "' + CitationService.escapeJson(article.edition) + '"')
    if (article.accessDate) fields.push('  "accessed": {"literal": "' + CitationService.escapeJson(article.accessDate) + '"}')
    if (article.conference) fields.push('  "event-title": "' + CitationService.escapeJson(article.conference) + '"')

    // Author
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      if (authors.length > 0) {
        const authorEntries = []
        for (let i = 0; i < authors.length; i++) {
          const a = authors[i]
          const isChinese = a.isChinese()
          if (isChinese) {
            // Chinese name: put full name in family, split first char
            const full = a.family
            if (full.length > 1) {
              authorEntries.push(' {"family": "' + CitationService.escapeJson(full.charAt(0)) +
                '", "given": "' + CitationService.escapeJson(full.substring(1)) + '"}')
            } else {
              authorEntries.push(' {"family": "' + CitationService.escapeJson(full) + '"}')
            }
          } else if (a.isOrganization) {
            authorEntries.push(' {"literal": "' + CitationService.escapeJson(a.literal) + '"}')
          } else {
            const family = CitationService.escapeJson(a.family)
            const given = CitationService.escapeJson(a.given)
            if (given.length > 0) {
              authorEntries.push(' {"family": "' + family + '", "given": "' + given + '"}')
            } else {
              authorEntries.push(' {"family": "' + family + '"}')
            }
          }
        }
        fields.push('  "author": [\n' + authorEntries.join(',\n') + '\n  ]')
      }
    }

    if (article.title.length > 0) {
      fields.push('  "title": "' + CitationService.escapeJson(article.title) + '"')
    }
    if (article.publication.length > 0) {
      const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
      fields.push('  "container-title": "' + CitationService.escapeJson(journalName) + '"')
      if (useAbbrev && journalName !== article.publication) {
        // When abbreviated, put the full title in container-title-short as a reference
        fields.push('  "container-title-short": "' + CitationService.escapeJson(article.publication) + '"')
      } else if (!useAbbrev) {
        const abbrev = CitationService.abbreviateJournal(article.publication)
        if (abbrev !== article.publication && abbrev.length > 0) {
          fields.push('  "container-title-short": "' + CitationService.escapeJson(abbrev) + '"')
        }
      }
    }
    if (Number.isFinite(article.year) && article.year > 0) {
      fields.push('  "issued": {"date-parts": [[' + article.year.toString() + ']]}')
    }
    if (article.volume.length > 0) {
      fields.push('  "volume": "' + CitationService.escapeJson(article.volume) + '"')
    }
    if (article.issue.length > 0) {
      fields.push('  "issue": "' + CitationService.escapeJson(article.issue) + '"')
    }
    if (article.pages.length > 0) {
      // CSL uses single hyphen for page ranges
      const cslPages = article.pages.replace(/--/g, '-')
      fields.push('  "page": "' + CitationService.escapeJson(cslPages) + '"')
    }
    if (article.doi.length > 0) {
      fields.push('  "DOI": "' + CitationService.escapeJson(CitationService.doi(article.doi)) + '"')
    }
    if (article.publisher.length > 0) {
      fields.push('  "publisher": "' + CitationService.escapeJson(article.publisher) + '"')
    }
    if (article.summary.length > 0) {
      fields.push('  "abstract": "' + CitationService.escapeJson(article.summary) + '"')
    }
    if (article.link.length > 0) {
      fields.push('  "URL": "' + CitationService.escapeJson(article.link) + '"')
    }
    if (article.keywords.length > 0) {
      fields.push('  "keyword": "' + CitationService.escapeJson(article.keywords) + '"')
    }

    return '{\n' + fields.join(',\n') + '\n}'
  }

  // ── Refer/BibIX ──────────────────────────────────────────
  static toRefer(article, useAbbrev = false) {
    const lines = []
    lines.push('%0 ' + CitationService.referType(CitationService.citationType(article)))

    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i]
        const name = a.family.length > 0 && a.given.length > 0
          ? a.family + ', ' + a.given
          : (a.family.length > 0 ? a.family : (a.given.length > 0 ? a.given : 'Unknown'))
        lines.push('%A ' + name)
      }
    }

    if (article.title.length > 0) { lines.push('%T ' + article.title) }
    if (article.publication.length > 0) {
      const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
      lines.push('%J ' + journalName)
    }
    if (article.year > 0) { lines.push('%D ' + article.year.toString()) }
    if (article.volume.length > 0) { lines.push('%V ' + article.volume) }
    if (article.issue.length > 0) { lines.push('%N ' + article.issue) }
    if (article.pages.length > 0) { lines.push('%P ' + article.pages) }
    if (article.doi.length > 0) { lines.push('%R ' + CitationService.doi(article.doi)) }
    if (article.publisher.length > 0) { lines.push('%I ' + article.publisher) }
    if (article.summary.length > 0) { lines.push('%X ' + article.summary) }
    if (article.keywords.length > 0) {
      const kws = article.keywords.split(new RegExp('[;,]'))
      const trimmed = []
      for (let i = 0; i < kws.length; i++) {
        const kw = kws[i].trim()
        if (kw.length > 0) { trimmed.push(kw) }
      }
      lines.push('%K ' + trimmed.join(', '))
    }
    if (article.link.length > 0) { lines.push('%U ' + article.link) }

    return lines.join('\n')
  }

  // ── RefWorks Tagged ──────────────────────────────────────
  static toRefWorks(article, useAbbrev = false) {
    const lines = []
    lines.push('RT ' + CitationService.refWorksType(CitationService.citationType(article)))
    lines.push('SR Electronic(1)')

    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i]
        lines.push('A1 ' + a.family + ',' + a.given)
      }
    }

    if (article.title.length > 0) { lines.push('T1 ' + article.title) }
    if (article.publication.length > 0) {
      const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
      lines.push('JF ' + journalName)
      if (useAbbrev && journalName !== article.publication) {
        lines.push('JO ' + article.publication)
      }
    }
    if (article.year > 0) { lines.push('YR ' + article.year.toString()) }
    if (article.volume.length > 0) { lines.push('VO ' + article.volume) }
    if (article.issue.length > 0) { lines.push('IS ' + article.issue) }
    if (article.pages.length > 0) {
      const dashIdx = article.pages.indexOf('-')
      if (dashIdx >= 0) {
        const sp = article.pages.substring(0, dashIdx).trim()
        const ep = article.pages.substring(dashIdx + 1).trim()
        if (sp.length > 0) { lines.push('SP ' + sp) }
        if (ep.length > 0) { lines.push('OP ' + ep) }
      } else {
        lines.push('SP ' + article.pages)
      }
    }
    if (article.doi.length > 0) { lines.push('DO ' + CitationService.doi(article.doi)) }
    if (article.publisher.length > 0) { lines.push('PB ' + article.publisher) }
    if (article.summary.length > 0) { lines.push('AB ' + article.summary) }
    if (article.keywords.length > 0) {
      const kws = article.keywords.split(new RegExp('[;,]'))
      const trimmed = []
      for (let i = 0; i < kws.length; i++) {
        const kw = kws[i].trim()
        if (kw.length > 0) { trimmed.push(kw) }
      }
      lines.push('KW ' + trimmed.join('; '))
    }
    if (article.link.length > 0) { lines.push('UL ' + article.link) }

    return lines.join('\n')
  }

  // ── MODS XML ─────────────────────────────────────────────
  static toMods(article, useAbbrev = false) {
    let xml = '<mods version="3.7">\n'
    xml += '  <typeOfResource>text</typeOfResource>\n'
    xml += '  <genre authority="local">' + CitationService.escapeXml(CitationService.citationType(article)) + '</genre>\n'

    if (article.title.length > 0) {
      xml += '  <titleInfo>\n    <title>' + CitationService.escapeXml(article.title) + '</title>\n  </titleInfo>\n'
    }

    // Authors
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i]
        xml += '  <name type="personal" usage="primary">\n'
        if (a.family.length > 0) { xml += '    <namePart type="family">' + CitationService.escapeXml(a.family) + '</namePart>\n' }
        if (a.given.length > 0) { xml += '    <namePart type="given">' + CitationService.escapeXml(a.given) + '</namePart>\n' }
        xml += '    <role><roleTerm type="text">author</roleTerm></role>\n'
        xml += '  </name>\n'
      }
    }

    if (article.year > 0) {
      xml += '  <originInfo>\n    <dateIssued>' + article.year.toString() + '</dateIssued>\n  </originInfo>\n'
    }

    if (article.publication.length > 0) {
      const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
      xml += '  <relatedItem type="host">\n'
      xml += '    <titleInfo><title>' + CitationService.escapeXml(journalName) + '</title></titleInfo>\n'
      if (useAbbrev && journalName !== article.publication) {
        xml += '    <titleInfo type="abbreviated"><title>' + CitationService.escapeXml(article.publication) + '</title></titleInfo>\n'
      }
      if (article.volume.length > 0) {
        xml += '    <part><detail type="volume"><number>' + CitationService.escapeXml(article.volume) + '</number></detail></part>\n'
      }
      if (article.issue.length > 0) {
        xml += '    <part><detail type="issue"><number>' + CitationService.escapeXml(article.issue) + '</number></detail></part>\n'
      }
      if (article.pages.length > 0) {
        const startPage = article.pages.split('-')[0].trim()
        if (startPage.length > 0) {
          xml += '    <part><extent unit="pages"><start>' + CitationService.escapeXml(startPage) + '</start></extent></part>\n'
        }
      }
      xml += '  </relatedItem>\n'
    }

    if (article.doi.length > 0) { xml += '  <identifier type="doi">' + CitationService.escapeXml(CitationService.doi(article.doi)) + '</identifier>\n' }
    if (article.link.length > 0) { xml += '  <identifier type="uri">' + CitationService.escapeXml(article.link) + '</identifier>\n' }
    if (article.summary.length > 0) { xml += '  <abstract>' + CitationService.escapeXml(article.summary) + '</abstract>\n' }
    if (article.keywords.length > 0) {
      const kws = article.keywords.split(new RegExp('[;,]'))
      for (let i = 0; i < kws.length; i++) {
        const kw = kws[i].trim()
        if (kw.length > 0) {
          xml += '  <subject><topic>' + CitationService.escapeXml(kw) + '</topic></subject>\n'
        }
      }
    }

    xml += '</mods>'
    return xml
  }

  // ── COinS ────────────────────────────────────────────────
  static toCoins(article, useAbbrev = false) {
    const params = []
    params.push('ctx_ver=Z39.88-2004')
    params.push('rft_val_fmt=' + encodeURIComponent('info:ofi/fmt:kev:mtx:journal'))
    params.push('rfr_id=' + encodeURIComponent('info:sid/zotero.org:1'))

    const genre = (CitationService.citationType(article) === 'book' || CitationService.citationType(article) === 'bookChapter')
      ? 'book' : 'article'
    params.push('rft.genre=' + genre)

    if (article.title.length > 0) { params.push('rft.atitle=' + encodeURIComponent(article.title)) }
    if (article.publication.length > 0) {
      const journalName = useAbbrev ? CitationService.abbreviateJournal(article.publication) : article.publication
      params.push('rft.jtitle=' + encodeURIComponent(journalName))
    }
    if (article.year > 0) { params.push('rft.date=' + article.year.toString()) }

    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      for (let i = 0; i < authors.length; i++) {
        const a = authors[i]
        if (a.family.length > 0) { params.push('rft.aulast=' + encodeURIComponent(a.family)) }
        if (a.given.length > 0) { params.push('rft.aufirst=' + encodeURIComponent(a.given)) }
      }
    }

    if (article.volume.length > 0) { params.push('rft.volume=' + encodeURIComponent(article.volume)) }
    if (article.issue.length > 0) { params.push('rft.issue=' + encodeURIComponent(article.issue)) }
    if (article.pages.length > 0) { params.push('rft.pages=' + encodeURIComponent(article.pages)) }
    if (article.doi.length > 0) { params.push('rft_id=' + encodeURIComponent('info:doi/' + CitationService.doi(article.doi))) }
    if (article.link.length > 0) { params.push('rft_id=' + encodeURIComponent(article.link)) }

    const ctx = params.join('&')
    return '<span class="Z3988" title="' + ctx + '">' + CitationService.escapeXml(article.title.length > 0 ? article.title : 'Untitled') + '</span>'
  }

  // ── Plain Text ───────────────────────────────────────────
  static toPlainText(article, index) {
    const num = index >= 0 ? '[' + (index + 1).toString() + '] ' : ''
    const authors = CitationService.getAuthors(article)

    let authorStr = ''
    if (authors.length === 0) {
      authorStr = ''
    } else if (authors.length === 1) {
      authorStr = authors[0].family + ', ' + AuthorName.getInitials(authors[0].given, true, true)
    } else if (authors.length <= 6) {
      const parts = []
      for (let i = 0; i < authors.length; i++) {
        const name = authors[i].family + ', ' + AuthorName.getInitials(authors[i].given, true, true)
        if (i === authors.length - 1) {
          parts.push('& ' + name)
        } else {
          parts.push(name)
        }
      }
      authorStr = parts.join(', ')
    } else {
      authorStr = authors[0].family + ', ' + AuthorName.getInitials(authors[0].given, true, true) + ', et al.'
    }

    const parts = []
    if (authorStr.length > 0) parts.push(authorStr.trim().replace(/,$/, ''))
    if (article.year > 0) parts.push('(' + article.year.toString() + ')')
    if (article.title.length > 0) parts.push(CitationService.sentence(article.title))
    const source = []
    if (article.publication.length > 0) source.push(article.publication)
    const volume = CitationService.volumeIssue(article)
    if (volume.length > 0) source.push(volume)
    if (article.pages.length > 0) source.push(article.pages)
    if (source.length > 0) parts.push(CitationService.sentence(source.join(', ')))
    if (article.doi.length > 0) parts.push('https://doi.org/' + CitationService.doi(article.doi))
    else if (article.link.length > 0) parts.push(article.link)
    return num + parts.join(' ')
  }

  /**
   * Single-article Plain Text (no index number).
   */
  static toPlainTextSingle(article) {
    return CitationService.toPlainText(article, -1)
  }

  // ════════════════════════════════════════════════════════════
  //  B) FORMATTED BIBLIOGRAPHY FORMATTERS (Plain Text)
  // ════════════════════════════════════════════════════════════

  // ── APA 7th Edition ─────────────────────────────────────
  static toApa(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.apaBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.apaBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.apaConference(article)
    }
    if (type === 'thesis') {
      return CitationService.apaThesis(article)
    }
    if (type === 'webpage') {
      return CitationService.apaWebpage(article)
    }
    if (type === 'report') {
      return CitationService.apaReport(article)
    }
    // Default: journal article
    return CitationService.apaJournal(article)
  }

  static toApaHtml(article) {
    return CitationService.htmlReference(article, CitationService.toApa(article), 1)
  }

  // ── MLA 9th Edition ─────────────────────────────────────
  static toMla(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.mlaBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.mlaBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.mlaConference(article)
    }
    if (type === 'webpage') {
      return CitationService.mlaWebpage(article)
    }
    return CitationService.mlaJournal(article)
  }

  static toMlaHtml(article) {
    return CitationService.htmlReference(article, CitationService.toMla(article), 2)
  }

  // ── Chicago 17th Edition ────────────────────────────────
  static toChicago(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.chicagoBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.chicagoBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.chicagoConference(article)
    }
    if (type === 'thesis') {
      return CitationService.chicagoThesis(article)
    }
    if (type === 'webpage') {
      return CitationService.chicagoWebpage(article)
    }
    return CitationService.chicagoJournal(article)
  }

  static toChicagoHtml(article) {
    return CitationService.htmlReference(article, CitationService.toChicago(article), 3)
  }

  // ── Harvard ─────────────────────────────────────────────
  static toHarvard(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.harvardBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.harvardBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.harvardConference(article)
    }
    if (type === 'webpage') {
      return CitationService.harvardWebpage(article)
    }
    return CitationService.harvardJournal(article)
  }

  static toHarvardHtml(article) {
    return CitationService.htmlReference(article, CitationService.toHarvard(article), 4)
  }

  // ── Vancouver / ICMJE ───────────────────────────────────
  static toVancouver(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.vancouverBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.vancouverBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.vancouverConference(article)
    }
    if (type === 'thesis') {
      return CitationService.vancouverThesis(article)
    }
    if (type === 'webpage') {
      return CitationService.vancouverWebpage(article)
    }
    return CitationService.vancouverJournal(article)
  }

  static toVancouverHtml(article) {
    return CitationService.htmlReference(article, CitationService.toVancouver(article), 5)
  }

  // ── IEEE ────────────────────────────────────────────────
  static toIeee(article) {
    return CitationService.toIeeeWithIndex(article, -1)
  }

  static toIeeeWithIndex(article, index) {
    const type = CitationService.citationType(article)
    let prefix = ''
    if (index >= 0) {
      prefix = '[' + (index + 1).toString() + '] '
    }
    let body = ''
    if (type === 'book') {
      body = CitationService.ieeeBook(article)
    } else if (type === 'bookChapter') {
      body = CitationService.ieeeBookChapter(article)
    } else if (type === 'conferencePaper') {
      body = CitationService.ieeeConference(article)
    } else if (type === 'thesis') {
      body = CitationService.ieeeThesis(article)
    } else if (type === 'webpage') {
      body = CitationService.ieeeWebpage(article)
    } else {
      body = CitationService.ieeeJournal(article)
    }
    return prefix + body
  }

  static toIeeeHtml(article) {
    return CitationService.htmlReference(article, CitationService.toIeee(article), 6)
  }

  // ── ACS ─────────────────────────────────────────────────
  static toAcs(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.acsBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.acsBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.acsConference(article)
    }
    return CitationService.acsJournal(article)
  }

  static toAcsHtml(article) {
    return CitationService.htmlReference(article, CitationService.toAcs(article), 7)
  }

  // ── GB/T 7714-2015 ─────────────────────────────────────
  static toGbt7714(article) {
    const type = CitationService.citationType(article)
    const isOnline = article.link.length > 0
    if (type === 'book') {
      return CitationService.gbtBook(article, isOnline)
    }
    if (type === 'bookChapter') {
      return CitationService.gbtBookChapter(article, isOnline)
    }
    if (type === 'conferencePaper') {
      return CitationService.gbtConference(article, isOnline)
    }
    if (type === 'thesis') {
      return CitationService.gbtThesis(article, isOnline)
    }
    if (type === 'report') {
      return CitationService.gbtReport(article, isOnline)
    }
    if (type === 'standard') {
      return CitationService.gbtStandard(article, isOnline)
    }
    if (type === 'patent') {
      return CitationService.gbtPatent(article)
    }
    if (type === 'webpage') {
      return CitationService.gbtWebpage(article)
    }
    return CitationService.gbtJournal(article, isOnline)
  }

  static toGbt7714Html(article) {
    return CitationService.toGbt7714(article)
  }

  // ════════════════════════════════════════════════════════════
  //  BATCH EXPORT
  // ════════════════════════════════════════════════════════════

  static formatArticles(articles, formatIndex, useAbbrev = false) {
    const parts = []
    const ids = formatIndex === 11 ? CitationService.cslIds(articles) : []
    for (let i = 0; i < articles.length; i++) {
      const formatted = CitationService.formatSingle(articles[i], formatIndex, i, useAbbrev, ids[i] ?? '')
      parts.push(formatted)
    }
    if (formatIndex === 0 || formatIndex === 9 || formatIndex === 12 || formatIndex === 13) {
      // BibTeX / RIS / Refer / RefWorks: double newline between entries
      return parts.join('\n\n')
    }
    if (formatIndex === 10) {
      // EndNote XML: join records inside a single <xml><records> wrapper
      return '<?xml version="1.0" encoding="UTF-8"?>\n<xml>\n  <records>\n' +
        parts.join('\n') +
        '\n  </records>\n</xml>'
    }
    if (formatIndex === 11) {
      // CSL JSON: wrap in array
      return '[' + parts.join(',\n') + ']'
    }
    if (formatIndex === 14) {
      // MODS XML: wrap in modsCollection
      return '<?xml version="1.0" encoding="UTF-8"?>\n<modsCollection xmlns="http://www.loc.gov/mods/v3">\n' +
        parts.join('\n') +
        '\n</modsCollection>'
    }
    // Text formats (APA, MLA, Chicago, Harvard, Vancouver, IEEE, ACS, GB/T, COinS, Plain Text): blank line between entries
    return parts.join('\n\n')
  }

  static formatArticlesHtml(articles, formatIndex, useAbbrev = false) {
    if (formatIndex === 0 || (formatIndex >= 9 && formatIndex <= 15)) {
      return '<pre>' + CitationService.escapeXml(CitationService.formatArticles(articles, formatIndex, useAbbrev)) + '</pre>'
    }
    const parts = []
    for (let i = 0; i < articles.length; i++) {
      const item = articles[i]
      const text = CitationService.formatSingle(item, formatIndex, i, useAbbrev)
      parts.push(CitationService.htmlReference(item, text, formatIndex))
    }
    return parts.join('\n')
  }

  static htmlReference(item, text, format) {
    // Locate runs in the plain reference first. Never substitute metadata into
    // markup that has already been generated, including inside href attributes.
    const doi = item.doi.trim()
    const doiPos = doi ? text.lastIndexOf(doi) : -1
    const url = 'https://doi.org/' + CitationService.doi(doi)
    const start = doiPos < 0 ? text.length : text.endsWith(url, doiPos + doi.length) ?
      doiPos + doi.length - url.length : doiPos
    const source = text.substring(0, start)
    const book = CitationService.citationType(item) === 'book'
    const journal = (book ? item.title : item.publication).trim()
    const pos = journal && format !== 16 ? source.lastIndexOf(journal) : -1
    let content = ''
    if (pos >= 0 && (book || !item.title || pos >= source.indexOf(item.title) + item.title.length)) {
      const rest = source.slice(pos + journal.length)
      const volume = ', ' + item.volume.trim()
      const extra = !book && format === 1 && volume.length > 2 && rest.startsWith(volume) ? volume.length : 0
      const end = pos + journal.length + extra
      content = CitationService.escapeXml(source.slice(0, pos)) + '<i>' +
        CitationService.escapeXml(source.slice(pos, end)) + '</i>' + CitationService.escapeXml(source.slice(end))
    } else {
      content = CitationService.escapeXml(source)
    }
    if (doiPos >= 0) {
      const end = doiPos + doi.length
      content += '<a href="' + CitationService.escapeXml(url) + '">' +
        CitationService.escapeXml(text.slice(start, end)) + '</a>' + CitationService.escapeXml(text.slice(end))
    }
    return '<p style="margin:0 0 6pt 1.5em;text-indent:-1.5em">' +
      content.replace(/\r\n?|\n/g, '<br>') + '</p>'
  }

  static getFileExtension(formatIndex) {
    if (formatIndex === 0) { return '.bib' }
    if (formatIndex === 9) { return '.ris' }
    if (formatIndex === 10) { return '.xml' }
    if (formatIndex === 11) { return '.json' }
    if (formatIndex === 12) { return '.txt' }
    if (formatIndex === 13) { return '.txt' }
    if (formatIndex === 14) { return '.xml' }
    if (formatIndex === 15) { return '.html' }
    if (formatIndex === 16) { return '.txt' }
    return '.txt'
  }

  // ════════════════════════════════════════════════════════════
  //  PRIVATE HELPERS — TYPE MAPPING
  // ════════════════════════════════════════════════════════════

  static bibtexEntryType(itemType) {
    if (itemType === 'journalArticle') { return 'article' }
    if (itemType === 'book') { return 'book' }
    if (itemType === 'bookChapter') { return 'incollection' }
    if (itemType === 'conferencePaper') { return 'inproceedings' }
    if (itemType === 'thesis') { return 'phdthesis' }
    if (itemType === 'report') { return 'techreport' }
    if (itemType === 'patent') return 'patent'
    if (/^[a-z]+$/.test(itemType) && !/^(comment|string|preamble)$/.test(itemType)) return itemType
    return 'misc'
  }

  static risType(itemType) {
    if (itemType === 'journalArticle') { return 'JOUR' }
    if (itemType === 'book') { return 'BOOK' }
    if (itemType === 'bookChapter') { return 'CHAP' }
    if (itemType === 'conferencePaper') { return 'CONF' }
    if (itemType === 'thesis') { return 'THES' }
    if (itemType === 'report') { return 'RPRT' }
    if (itemType === 'standard') { return 'STD' }
    if (itemType === 'patent') { return 'PAT' }
    if (itemType === 'dataset') return 'DATA'
    if (itemType === 'software') return 'COMP'
    if (itemType === 'preprint') return 'UNPB'
    if (itemType === 'webpage') { return 'ELEC' }
    return 'GEN'
  }

  static endnoteRefType(itemType) {
    if (itemType === 'journalArticle') { return 'Journal Article' }
    if (itemType === 'book') { return 'Book' }
    if (itemType === 'bookChapter') { return 'Book Section' }
    if (itemType === 'conferencePaper') { return 'Conference Proceedings' }
    if (itemType === 'thesis') { return 'Thesis' }
    if (itemType === 'report') { return 'Report' }
    if (itemType === 'standard') { return 'Standard' }
    if (itemType === 'patent') { return 'Patent' }
    if (itemType === 'misc') { return 'Generic' }
    if (itemType === 'webpage') { return 'Web Page' }
    if (itemType === 'dataset') return 'Dataset'
    if (itemType === 'software') return 'Computer Program'
    if (itemType === 'preprint') return 'Preprint'
    return 'Generic'
  }

  static endnoteRefNum(itemType) {
    if (itemType === 'journalArticle') { return '17' }
    if (itemType === 'book') { return '1' }
    if (itemType === 'bookChapter') { return '5' }
    if (itemType === 'conferencePaper') { return '10' }
    if (itemType === 'thesis') { return '32' }
    if (itemType === 'report') { return '14' }
    if (itemType === 'standard') { return '39' }
    if (itemType === 'patent') { return '26' }
    if (itemType === 'misc') { return '13' }
    if (itemType === 'webpage') { return '16' }
    if (itemType === 'software') return '9'
    return '13'
  }

  // ════════════════════════════════════════════════════════════
  //  IN-TEXT CITATION
  // ════════════════════════════════════════════════════════════

  /**
   * Format an in-text citation for a single article.
   *
   * Numeric styles (数字制): [1] or (1) depending on style
   * Author-date styles (作者-年份制): (Smith, 2024) or (Smith & Doe, 2024) etc.
   * MLA: (Smith 421) — author + page number
   *
   * @param article - The literature item
   * @param formatIndex - Format index (0-21, same as bibliography)
   * @param index - Citation number (0-based, used for numeric styles)
   * @returns In-text citation string
   */
  static formatInTextCitation(article, formatIndex, index) {
    switch (formatIndex) {
      // Data formats — no in-text citation, return empty
      case 0:  // BibTeX
      case 9:  // RIS
      case 10: // EndNote XML
      case 11: // CSL JSON
      case 12: // Refer
      case 13: // RefWorks
      case 14: // MODS
      case 15: // COinS
      case 16: // Plain Text
        return ''

      // Numeric styles — number in brackets/parens
      case 6:  // IEEE: [1]
        return '[' + (index + 1).toString() + ']'
      case 7:  // ACS: (1)
        return '(' + (index + 1).toString() + ')'
      case 5:  // Vancouver: (1)
        return '(' + (index + 1).toString() + ')'
      case 17: // Nature: [1] (superscript in real use, plain text here)
        return '[' + (index + 1).toString() + ']'
      case 18: // AIP: [1]
        return '[' + (index + 1).toString() + ']'
      case 19: // AMA: [1] (superscript in real use, plain text here)
        return '[' + (index + 1).toString() + ']'
      case 8:  // GB/T 7714 顺序编码: [1]
        return '[' + (index + 1).toString() + ']'
      case 20: // Chicago Notes: 1. (note number)
        return (index + 1).toString() + '.'

      // Author-date styles
      case 1:  // APA
        return CitationService.inTextApa(article)
      case 3:  // Chicago Author-Date
        return CitationService.inTextChicagoAd(article)
      case 4:  // Harvard
        return CitationService.inTextHarvard(article)
      case 2:  // MLA
        return CitationService.inTextMla(article)
      case 21: // GB/T Author-Date
        return CitationService.inTextGbtAuthorDate(article)

      default:
        return '[' + (index + 1).toString() + ']'
    }
  }

  /**
   * Format in-text citations for multiple articles.
   * Numeric styles: [1, 2, 3] or (1, 2, 3)
   * Author-date styles: (Smith, 2024; Doe, 2024)
   *
   * @param articles - Array of literature items
   * @param formatIndex - Format index
   * @returns Combined in-text citation string
   */
  static formatInTextCitations(articles, formatIndex) {
    if (articles.length === 0) {
      return ''
    }
    if (articles.length === 1) {
      return CitationService.formatInTextCitation(articles[0], formatIndex, 0)
    }

    // Data formats — no in-text citation
    if (formatIndex === 0 || formatIndex === 9 || formatIndex === 10 ||
      formatIndex === 11 || formatIndex === 12 || formatIndex === 13 ||
      formatIndex === 14 || formatIndex === 15 || formatIndex === 16) {
      return ''
    }

    // Numeric styles: combine into single bracketed expression
    const isNumeric = formatIndex === 6 || formatIndex === 7 || formatIndex === 5 ||
      formatIndex === 17 || formatIndex === 18 || formatIndex === 19 ||
      formatIndex === 8 || formatIndex === 20

    if (isNumeric) {
      const nums = []
      for (let i = 0; i < articles.length; i++) {
        nums.push((i + 1).toString())
      }

      // Determine bracket style from first citation
      if (formatIndex === 7 || formatIndex === 5) {
        // ACS / Vancouver: (1, 2, 3)
        return '(' + nums.join(', ') + ')'
      }
      if (formatIndex === 20) {
        // Chicago Notes: 1, 2, 3
        return nums.join(', ')
      }
      // IEEE / Nature / AIP / AMA / GB/T 7714: [1, 2, 3]
      return '[' + nums.join(', ') + ']'
    }

    // Author-date styles: combine with semicolons inside one set of parens
    const citations = []
    for (let i = 0; i < articles.length; i++) {
      const citation = CitationService.formatInTextCitation(articles[i], formatIndex, i)
      // Strip outer parens from individual citations to combine: (Smith, 2024) → Smith, 2024
      const inner = citation.replace(/^\(/, '').replace(/\)$/, '')
      citations.push(inner)
    }
    return '(' + citations.join('; ') + ')'
  }

  // ── Author-Date In-Text Formatters ─────────────────────────

  /**
   * APA in-text: (Smith, 2024) / (Smith & Doe, 2024) / (Smith et al., 2024)
   */
  static inTextApa(article) {
    const authors = CitationService.getAuthors(article)
    const year = CitationService.yearStr(article.year)

    if (authors.length === 0) {
      return '("' + article.title.substring(0, 30) + '...", ' + year + ')'
    }

    const isChinese = authors[0].isChinese()

    if (authors.length === 1) {
      const name = isChinese ? authors[0].literal : authors[0].formatApaShort()
      return '(' + name + ', ' + year + ')'
    }
    if (authors.length === 2) {
      if (isChinese) {
        return '(' + authors[0].literal + ' & ' + authors[1].literal + ', ' + year + ')'
      }
      return '(' + authors[0].formatApaShort() + ' & ' + authors[1].formatApaShort() + ', ' + year + ')'
    }
    // 3+ authors
    const first = isChinese ? authors[0].literal : authors[0].formatApaShort()
    const etAl = isChinese ? '等' : 'et al.'
    return '(' + first + ' ' + etAl + ', ' + year + ')'
  }

  /**
   * Chicago Author-Date in-text: (Smith 2024) / (Smith and Doe 2024) / (Smith et al. 2024)
   * Note: Chicago AD uses no comma between author and year, and "and" not "&"
   */
  static inTextChicagoAd(article) {
    const authors = CitationService.getAuthors(article)
    const year = CitationService.yearStr(article.year)

    if (authors.length === 0) {
      return '("' + article.title.substring(0, 20) + '", ' + year + ')'
    }

    const isChinese = authors[0].isChinese()

    if (authors.length === 1) {
      const name = isChinese ? authors[0].literal : authors[0].formatApaShort()
      return '(' + name + ' ' + year + ')'
    }
    if (authors.length === 2) {
      if (isChinese) {
        return '(' + authors[0].literal + '和' + authors[1].literal + ' ' + year + ')'
      }
      return '(' + authors[0].formatApaShort() + ' and ' + authors[1].formatApaShort() + ' ' + year + ')'
    }
    const first = isChinese ? authors[0].literal : authors[0].formatApaShort()
    const etAl = isChinese ? '等' : 'et al.'
    return '(' + first + ' ' + etAl + ' ' + year + ')'
  }

  /**
   * Harvard in-text: (Smith, 2024) / (Smith and Doe, 2024) / (Smith et al., 2024)
   * Similar to APA but uses "and" not "&"
   */
  static inTextHarvard(article) {
    const authors = CitationService.getAuthors(article)
    const year = CitationService.yearStr(article.year)

    if (authors.length === 0) {
      return '(Anon., ' + year + ')'
    }

    const isChinese = authors[0].isChinese()

    if (authors.length === 1) {
      const name = isChinese ? authors[0].literal : authors[0].formatApaShort()
      return '(' + name + ', ' + year + ')'
    }
    if (authors.length === 2) {
      if (isChinese) {
        return '(' + authors[0].literal + '和' + authors[1].literal + ', ' + year + ')'
      }
      return '(' + authors[0].formatApaShort() + ' and ' + authors[1].formatApaShort() + ', ' + year + ')'
    }
    const first = isChinese ? authors[0].literal : authors[0].formatApaShort()
    const etAl = isChinese ? '等' : 'et al.'
    return '(' + first + ' ' + etAl + ', ' + year + ')'
  }

  /**
   * MLA in-text: (Smith 421) / (Smith and Doe 421) / (Smith et al. 421)
   * Uses page number instead of year
   */
  static inTextMla(article) {
    const authors = CitationService.getAuthors(article)
    // MLA uses the first page number, not year
    let page = ''
    if (article.pages.length > 0) {
      const dashIdx = article.pages.indexOf('-')
      if (dashIdx >= 0) {
        page = article.pages.substring(0, dashIdx)
      } else {
        page = article.pages
      }
    }

    if (authors.length === 0) {
      return '("' + article.title.substring(0, 20) + '")'
    }

    const isChinese = authors[0].isChinese()

    if (authors.length === 1) {
      const name = isChinese ? authors[0].literal : authors[0].formatApaShort()
      if (page.length > 0) {
        return '(' + name + ' ' + page + ')'
      }
      return '(' + name + ')'
    }
    if (authors.length === 2) {
      if (isChinese) {
        const n1 = authors[0].literal
        const n2 = authors[1].literal
        if (page.length > 0) {
          return '(' + n1 + '和' + n2 + ' ' + page + ')'
        }
        return '(' + n1 + '和' + n2 + ')'
      }
      const n1 = authors[0].formatApaShort()
      const n2 = authors[1].formatApaShort()
      if (page.length > 0) {
        return '(' + n1 + ' and ' + n2 + ' ' + page + ')'
      }
      return '(' + n1 + ' and ' + n2 + ')'
    }
    // 3+ authors
    const first = isChinese ? authors[0].literal : authors[0].formatApaShort()
    const etAl = isChinese ? '等' : 'et al.'
    if (page.length > 0) {
      return '(' + first + ' ' + etAl + ' ' + page + ')'
    }
    return '(' + first + ' ' + etAl + ')'
  }

  /**
   * GB/T Author-Date in-text: (SMITH, 2024) / (张伟, 2024) / (SMITH et al., 2024) / (张伟等, 2024)
   */
  static inTextGbtAuthorDate(article) {
    const authors = CitationService.getAuthors(article)
    const year = CitationService.yearStr(article.year)

    if (authors.length === 0) {
      return '(' + year + ')'
    }

    const isChinese = authors[0].isChinese()

    if (isChinese) {
      const name = authors[0].literal
      if (authors.length === 1) {
        return '(' + name + ', ' + year + ')'
      }
      return '(' + name + '等, ' + year + ')'
    }

    // English: uppercase surname
    const lastName = authors[0].family.toUpperCase()
    if (authors.length === 1) {
      return '(' + lastName + ', ' + year + ')'
    }
    if (authors.length <= 3) {
      return '(' + lastName + ' et al., ' + year + ')'
    }
    return '(' + lastName + ' et al., ' + year + ')'
  }

  static gbtTypeMarker(itemType, isOnline) {
    let marker = '[J]'
    if (itemType === 'journalArticle') { marker = '[J]' }
    else if (itemType === 'book') { marker = '[M]' }
    else if (itemType === 'bookChapter') { marker = '[M]' }
    else if (itemType === 'conferencePaper') { marker = '[C]' }
    else if (itemType === 'thesis') { marker = '[D]' }
    else if (itemType === 'report') { marker = '[R]' }
    else if (itemType === 'standard') { marker = '[S]' }
    else if (itemType === 'patent') { marker = '[P]' }
    else if (itemType === 'webpage') { marker = '[EB/OL]' }
    else if (itemType === 'dataset') marker = '[DS]'
    else if (itemType === 'software') marker = '[CP]'
    else if (itemType === 'preprint') marker = '[PP]'
    else { marker = '[Z]' }

    if (isOnline && itemType !== 'webpage') {
      // Append /OL for online versions
      marker = marker.substring(0, marker.length - 1) + '/OL]'
    }
    return marker
  }

  static cslType(itemType) {
    if (itemType === 'journalArticle') { return 'article-journal' }
    if (itemType === 'book') { return 'book' }
    if (itemType === 'bookChapter') { return 'chapter' }
    if (itemType === 'conferencePaper') { return 'paper-conference' }
    if (itemType === 'thesis') { return 'thesis' }
    if (itemType === 'report') { return 'report' }
    if (itemType === 'webpage') { return 'webpage' }
    if (itemType === 'standard' || itemType === 'dataset' || itemType === 'software') return itemType
    if (itemType === 'preprint') return 'article'
    if (itemType === 'patent') { return 'patent' }
    return 'document'
  }

  static referType(itemType) {
    if (itemType === 'journalArticle') { return 'Journal Article' }
    if (itemType === 'book') { return 'Book' }
    if (itemType === 'bookChapter') { return 'Book Section' }
    if (itemType === 'conferencePaper') { return 'Conference Paper' }
    if (itemType === 'thesis') { return 'Thesis' }
    if (itemType === 'report') { return 'Report' }
    if (itemType === 'webpage') { return 'Web Page' }
    if (itemType === 'standard') { return 'Standard' }
    if (itemType === 'patent') { return 'Patent' }
    return 'Document'
  }

  static refWorksType(itemType) {
    if (itemType === 'journalArticle') { return 'Journal Article' }
    if (itemType === 'book') { return 'Book, Whole' }
    if (itemType === 'bookChapter') { return 'Book Section' }
    if (itemType === 'conferencePaper') { return 'Conference Paper' }
    if (itemType === 'thesis') { return 'Dissertation/Thesis' }
    if (itemType === 'report') { return 'Report' }
    if (itemType === 'webpage') { return 'Web Page' }
    if (itemType === 'standard') { return 'Report' }
    if (itemType === 'patent') { return 'Patent' }
    return 'Generic'
  }

  // ════════════════════════════════════════════════════════════
  //  PRIVATE HELPERS — ESCAPING
  // ════════════════════════════════════════════════════════════

  static escapeBibtex(s, verbatim = false) {
    // Preserve URL fragments, query separators and percent encoding in
    // verbatim fields while protecting the enclosing BibTeX delimiters.
    const special = verbatim ? /[\\{}]/g : /[\\&%$#_{}]/g
    return s.replace(special, (char) =>
      char === '\\' ? '\\textbackslash{}' : '\\' + char)
  }

  static escapeXml(s) {
    let result = s
    result = CitationService.replaceAll(result, '&', '&amp;')
    result = CitationService.replaceAll(result, '<', '&lt;')
    result = CitationService.replaceAll(result, '>', '&gt;')
    result = CitationService.replaceAll(result, '"', '&quot;')
    result = CitationService.replaceAll(result, "'", '&apos;')
    return result
  }

  static escapeJson(s) {
    return JSON.stringify(s).slice(1, -1)
  }

  static replaceAll(s, search, replacement) {
    if (search.length === 0) {
      return s
    }
    // Guard: if replacement contains search, split-join would loop forever.
    // Use indexOf + substring approach instead, advancing past each replacement.
    if (replacement.indexOf(search) >= 0) {
      let result = ''
      let idx = 0
      let nextIdx = s.indexOf(search, idx)
      while (nextIdx >= 0) {
        result += s.substring(idx, nextIdx) + replacement
        idx = nextIdx + search.length
        nextIdx = s.indexOf(search, idx)
      }
      result += s.substring(idx)
      return result
    }
    return s.split(search).join(replacement)
  }

  static bibtexPages(pages) {
    // Convert single dash to double dash for BibTeX page ranges ("421-438" → "421--438")
    // But avoid converting already-double-dashed ranges ("421--438" should stay as-is)
    const doubleDashIdx = pages.indexOf('--')
    if (doubleDashIdx >= 0) {
      // Already has double dash, return as-is
      return pages
    }
    const dashIdx = pages.indexOf('-')
    if (dashIdx >= 0 && dashIdx > 0 && dashIdx < pages.length - 1) {
      return pages.substring(0, dashIdx) + '--' + pages.substring(dashIdx + 1)
    }
    return pages
  }

  // ════════════════════════════════════════════════════════════
  //  PRIVATE HELPERS — AUTHOR FORMATTING
  // ════════════════════════════════════════════════════════════

  /**
   * Format author list for APA style.
   * 1-20: all listed. 21+: first 19, ..., last.
   */
  static formatAuthorListApa(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length === 1) {
      return authors[0].formatApa()
    }
    if (authors.length === 2) {
      return authors[0].formatApa() + ', & ' + authors[1].formatApa()
    }
    if (authors.length <= 20) {
      const parts = []
      for (let i = 0; i < authors.length - 1; i++) {
        parts.push(authors[i].formatApa() + ',')
      }
      parts.push('& ' + authors[authors.length - 1].formatApa())
      return parts.join(' ')
    }
    // 21+ authors: first 19, ..., last
    const parts = []
    for (let i = 0; i < 19; i++) {
      parts.push(authors[i].formatApa() + ',')
    }
    parts.push('...')
    parts.push('& ' + authors[authors.length - 1].formatApa())
    return parts.join(' ')
  }

  /**
   * Format author list for MLA style.
   * 1: "Family, Given". 2: "Family, Given, and Given Family". 3+: "Family, Given, et al."
   */
  static formatAuthorListMla(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length === 1) {
      return authors[0].formatMla()
    }
    if (authors.length === 2) {
      return authors[0].formatMla() + ', and ' + authors[1].formatMlaSubsequent()
    }
    // 3+: first author + et al.
    return authors[0].formatMla() + ', et al.'
  }

  /**
   * Format author list for Chicago Bibliography.
   * First: "Family, Given,". Subsequent: "Given Family". Last: "and Given Family"
   */
  static formatAuthorListChicagoBib(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length === 1) {
      return authors[0].formatChicagoBib()
    }
    if (authors.length === 2) {
      return authors[0].formatChicagoBib() + ', and ' + authors[1].formatMlaSubsequent()
    }
    const parts = []
    for (let i = 0; i < authors.length - 1; i++) {
      if (i === 0) {
        parts.push(authors[i].formatChicagoBib())
      } else {
        parts.push(authors[i].formatMlaSubsequent())
      }
    }
    parts.push('and ' + authors[authors.length - 1].formatMlaSubsequent())
    return parts.join(', ')
  }

  /**
   * Format author list for Harvard.
   * "Family, I.I.; Family, I.I."
   */
  static formatAuthorListHarvard(authors) {
    if (authors.length === 0) {
      return ''
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      parts.push(authors[i].formatHarvard())
    }
    return parts.join('; ')
  }

  /**
   * Format author list for Vancouver.
   * Up to 6, then "et al."
   */
  static formatAuthorListVancouver(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length <= 6) {
      const parts = []
      for (let i = 0; i < authors.length; i++) {
        parts.push(authors[i].formatVancouver())
      }
      return parts.join(', ')
    }
    const parts = []
    for (let i = 0; i < 6; i++) {
      parts.push(authors[i].formatVancouver())
    }
    parts.push('et al')
    return parts.join(', ')
  }

  /**
   * Format author list for IEEE.
   * Up to 6, then "et al."
   */
  static formatAuthorListIeee(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length === 1) {
      return authors[0].formatIeee()
    }
    if (authors.length === 2) {
      return authors[0].formatIeee() + ' and ' + authors[1].formatIeee()
    }
    if (authors.length <= 6) {
      const parts = []
      for (let i = 0; i < authors.length - 1; i++) {
        parts.push(authors[i].formatIeee())
      }
      return parts.join(', ') + ', and ' + authors[authors.length - 1].formatIeee()
    }
    const parts = []
    for (let i = 0; i < 6; i++) {
      parts.push(authors[i].formatIeee())
    }
    parts.push('et al.')
    return parts.join(', ')
  }

  /**
   * Format author list for ACS.
   * Semicolon between authors.
   */
  static formatAuthorListAcs(authors) {
    if (authors.length === 0) {
      return ''
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      parts.push(authors[i].formatAcs())
    }
    return parts.join('; ')
  }

  /**
   * Format author list for GB/T 7714.
   * Chinese: keep order, over 3: first 3 + "等" or "et al."
   * Western: "FAMILY G" format, over 3: first 3 + ","
   */
  static formatAuthorListGbt(authors) {
    if (authors.length === 0) {
      return ''
    }
    // Check if any Chinese authors
    const hasChinese = authors.length > 0 && authors[0].isChinese()

    if (authors.length <= 3) {
      const parts = []
      for (let i = 0; i < authors.length; i++) {
        parts.push(authors[i].formatGbtChinese())
      }
      return parts.join(', ')
    }
    // Over 3 authors: first 3 + 等/et al.
    const parts = []
    for (let i = 0; i < 3; i++) {
      parts.push(authors[i].formatGbtChinese())
    }
    if (hasChinese) {
      parts.push('等')
    } else {
      parts.push('et al.')
    }
    return parts.join(', ')
  }

  /**
   * Format author list for BibTeX.
   * "Family, Given and Family, Given"
   */
  static formatAuthorListBibtex(authors) {
    if (authors.length === 0) {
      return ''
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      const name = authors[i]
      parts.push(name.isOrganization ? '{' + CitationService.escapeBibtex(name.literal) + '}' :
        CitationService.escapeBibtex(name.formatBibtex()))
    }
    return parts.join(' and ')
  }

  // ════════════════════════════════════════════════════════════
  //  PRIVATE HELPERS — TEXT UTILITIES
  // ════════════════════════════════════════════════════════════

  /**
   * Convert title to sentence case (APA style).
   * Lowercase all except: first word, first word after colon, proper nouns.
   * Since proper noun detection is complex, we just lowercase and capitalize
   * first word and first word after colon.
   */
  static sentenceCase(title) {
    if (title.length === 0) {
      return ''
    }
    const lower = title.toLowerCase()
    // Capitalize first character
    let result = lower.charAt(0).toUpperCase() + lower.substring(1)
    // Capitalize first word after colon
    const colonIdx = result.indexOf(': ')
    if (colonIdx >= 0 && colonIdx + 2 < result.length) {
      result = result.substring(0, colonIdx + 2) +
        result.charAt(colonIdx + 2).toUpperCase() +
        result.substring(colonIdx + 3)
    }
    return result
  }

  /**
   * Get year string for display, or "n.d." if no year.
   */
  static yearStr(year) {
    return year > 0 ? year.toString() : 'n.d.'
  }

  /**
   * Abbreviate a journal title using the ISO 4 / NLM / CASSI abbreviation database.
   * Returns the abbreviation if found (with periods per ISO 4), otherwise ISO 4
   * word-by-word abbreviation, otherwise the original title.
   * Only use this for journal names — NOT for book titles, conference names, etc.
   * Chinese journal names are never abbreviated.
   */
  static abbreviateJournal(journalTitle) {
    return abbreviations.get(journalTitle.toLowerCase()) || journalTitle
  }

  /**
   * Get author text from article, parsing into AuthorName array.
   */
  static getAuthors(article) {
    if (article.author.length === 0) {
      return []
    }
    return AuthorName.parseAuthors(article.author)
  }

  // ════════════════════════════════════════════════════════════
  //  APA — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static apaJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    const year = CitationService.yearStr(article.year)
    parts.push('(' + year + ').')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    const pubParts = []
    if (article.publication.length > 0) {
      // APA uses full journal name, NOT abbreviated
      pubParts.push(article.publication)
    }
    if (article.volume.length > 0) {
      pubParts.push(article.volume)
      if (article.issue.length > 0) {
        pubParts[pubParts.length - 1] = pubParts[pubParts.length - 1] + '(' + article.issue + ')'
      }
    }
    if (article.pages.length > 0) {
      pubParts.push(article.pages)
    }
    if (pubParts.length > 0) {
      parts.push(CitationService.sentence(pubParts.join(', ')))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi))
    } else if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  static apaBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      // APA: book titles keep original case (not sentence case) — but italic in HTML
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi))
    }
    return parts.join(' ')
  }

  static apaBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    if (article.publication.length > 0) {
      const inPart = 'In ' + article.publication
      if (article.pages.length > 0) {
        parts.push(inPart + ' (pp. ' + article.pages + ').')
      } else {
        parts.push(CitationService.sentence(inPart))
      }
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi))
    }
    return parts.join(' ')
  }

  static apaConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    const confParts = []
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      confParts.push(confName)
    }
    if (article.pages.length > 0) {
      confParts.push('pp. ' + article.pages)
    }
    if (confParts.length > 0) {
      parts.push(CitationService.sentence(confParts.join(', ')))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi))
    }
    return parts.join(' ')
  }

  static apaThesis(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      const institution = article.publisher.trim() || article.publication.trim()
      parts.push(article.title.trimEnd() + (LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? " [Master's thesis" : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? ' [Thesis' : ' [Doctoral dissertation') +
        (institution.length > 0 ? ', ' + institution : '') + '].')
    }
    if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  static apaWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(article.publication))
    }
    if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  static apaReport(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListApa(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ').')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi))
    } else if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  MLA — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static mlaJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListMla(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    const containerParts = []
    if (article.publication.length > 0) {
      containerParts.push(article.publication)
    }
    if (article.volume.length > 0) {
      containerParts.push('vol. ' + article.volume)
    }
    if (article.issue.length > 0) {
      containerParts.push('no. ' + article.issue)
    }
    if (article.year > 0) {
      containerParts.push(article.year.toString())
    }
    if (article.pages.length > 0) {
      containerParts.push('pp. ' + article.pages)
    }
    if (containerParts.length > 0) {
      parts.push(CitationService.sentence(containerParts.join(', ')))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi) + '.')
    } else if (article.link.length > 0) {
      parts.push(article.link + '.')
    }
    return parts.join(' ')
  }

  static mlaBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListMla(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    } else if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return parts.join(' ')
  }

  static mlaBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListMla(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.publication.length > 0) {
      let bookPart = article.publication
      if (article.pages.length > 0) {
        bookPart += ', pp. ' + article.pages
      }
      parts.push(CitationService.sentence(bookPart))
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    }
    return parts.join(' ')
  }

  static mlaConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListMla(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(CitationService.sentence(confName))
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.pages.length > 0) {
      parts.push('pp. ' + article.pages + '.')
    }
    return parts.join(' ')
  }

  static mlaWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListMla(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(article.publication))
    }
    if (article.link.length > 0) {
      parts.push(article.link + '.')
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  CHICAGO — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static chicagoJournal(article) {
    // Chicago Author-Date: Smith, John. 2023. "Example Paper." Nature 12, no. 3: 1–10.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    // Year comes right after author in Chicago Author-Date
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    // Build publication: Journal Vol, no. Issue: Pages.
    let pubStr = ''
    if (article.publication.length > 0) {
      // Chicago uses full journal name, NOT abbreviated
      pubStr += article.publication
    }
    if (article.volume.length > 0) {
      pubStr += (pubStr.length > 0 ? ' ' : '') + article.volume
    }
    if (article.issue.length > 0) {
      pubStr += (pubStr.length > 0 ? ', ' : '') + 'no. ' + article.issue
    }
    if (article.pages.length > 0) {
      pubStr += (pubStr.length > 0 ? ': ' : '') + article.pages
    }
    if (pubStr.length > 0) {
      parts.push(CitationService.sentence(pubStr))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi) + '.')
    }
    return parts.join(' ')
  }

  static chicagoBook(article) {
    // Chicago Author-Date: Smith, John. 2023. Book Title. Publisher.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    if (article.doi.length > 0) {
      parts.push('https://doi.org/' + CitationService.doi(article.doi) + '.')
    }
    return parts.join(' ')
  }

  static chicagoBookChapter(article) {
    // Chicago Author-Date: Smith, John. 2023. "Chapter Title." In Book Title, 345–367. Publisher.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.publication.length > 0) {
      const inPart = 'In ' + article.publication
      if (article.pages.length > 0) {
        parts.push(inPart + ', ' + article.pages + '.')
      } else {
        parts.push(CitationService.sentence(inPart))
      }
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    return parts.join(' ')
  }

  static chicagoConference(article) {
    // Chicago Author-Date: Smith, John. 2023. "Paper Title." Paper presented at Conference.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(CitationService.sentence('Paper presented at ' + confName))
    }
    return parts.join(' ')
  }

  static chicagoThesis(article) {
    // Chicago Author-Date: Smith, John. 2023. "Thesis Title." PhD diss., University.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      parts.push(CitationService.sentence((LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "Master's thesis, " : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'Thesis, ' : 'PhD diss., ') + school))
    } else {
      parts.push(LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "Master's thesis" : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'Thesis' : 'PhD diss.')
    }
    return parts.join(' ')
  }

  static chicagoWebpage(article) {
    // Chicago Author-Date: Smith, John. 2023. "Page Title." Website. URL.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoBib(authors) + '.')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(article.publication))
    }
    if (article.link.length > 0) {
      parts.push(article.link + '.')
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  HARVARD — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static harvardJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListHarvard(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ')')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    if (article.publication.length > 0) {
      // Harvard uses full journal name, NOT abbreviated
      parts.push(article.publication + ',')
    }
    if (article.volume.length > 0) {
      parts.push(article.volume)
    }
    if (article.issue.length > 0) {
      parts.push('(' + article.issue + ')')
    }
    if (article.pages.length > 0) {
      parts.push('pp. ' + article.pages + '.')
    }
    if (article.doi.length > 0) {
      parts.push('Available at: https://doi.org/' + CitationService.doi(article.doi) + '.')
    } else if (article.link.length > 0) {
      parts.push('Available at: ' + article.link + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static harvardBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListHarvard(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ')')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    return parts.join(' ')
  }

  static harvardBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListHarvard(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ')')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    if (article.publication.length > 0) {
      const inPart = 'In: ' + article.publication
      if (article.pages.length > 0) {
        parts.push(inPart + ', pp. ' + article.pages + '.')
      } else {
        parts.push(CitationService.sentence(inPart))
      }
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    return parts.join(' ')
  }

  static harvardConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListHarvard(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ')')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(CitationService.sentence('Paper presented at ' + confName))
    }
    return parts.join(' ')
  }

  static harvardWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListHarvard(authors))
    }
    parts.push('(' + CitationService.yearStr(article.year) + ')')
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(article.publication))
    }
    if (article.link.length > 0) {
      parts.push('Available at: ' + article.link + '.')
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  VANCOUVER — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static vancouverJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    // Vancouver format: Journal. Year;Vol(Issue):Pages.
    let pubStr = ''
    if (article.publication.length > 0) {
      pubStr += CitationService.sentence(CitationService.abbreviateJournal(article.publication))
    }
    if (article.year > 0) {
      pubStr += (pubStr.length > 0 ? ' ' : '') + article.year.toString()
    }
    const volumeIssue = CitationService.volumeIssue(article)
    if (volumeIssue.length > 0) {
      pubStr += (article.year > 0 ? ';' : pubStr.length > 0 ? ' ' : '') + volumeIssue
    }
    if (article.pages.length > 0) {
      pubStr += (volumeIssue.length > 0 || article.year > 0 ? ':' : pubStr.length > 0 ? ' ' : '') + article.pages
    }
    if (pubStr.length > 0) {
      parts.push(CitationService.sentence(pubStr))
    }
    if (article.doi.length > 0) {
      parts.push('doi:' + CitationService.doi(article.doi))
    }
    return parts.join(' ')
  }

  static vancouverBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim() + ';')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static vancouverBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    if (article.publication.length > 0) {
      const inPart = 'In: ' + article.publication
      if (article.pages.length > 0) {
        parts.push(CitationService.sentence(inPart) + ' p. ' + CitationService.sentence(article.pages))
      } else {
        parts.push(CitationService.sentence(inPart))
      }
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim() + ';')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static vancouverConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(CitationService.sentenceCase(article.title)))
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(confName + ';')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static vancouverThesis(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      parts.push('[' + (LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "master's thesis" : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'thesis' : 'dissertation') + ']. ' + school + ';')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static vancouverWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListVancouver(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(article.publication))
    }
    if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  IEEE — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static ieeeJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    const pubParts = []
    if (article.publication.length > 0) {
      pubParts.push(CitationService.abbreviateJournal(article.publication))
    }
    if (article.volume.length > 0) {
      pubParts.push('vol. ' + article.volume)
    }
    if (article.issue.length > 0) {
      pubParts.push('no. ' + article.issue)
    }
    if (article.pages.length > 0) {
      pubParts.push('pp. ' + article.pages)
    }
    if (article.year > 0) {
      pubParts.push(article.year.toString())
    }
    if (pubParts.length > 0) {
      parts.push(CitationService.sentence(pubParts.join(', ')))
    }
    if (article.doi.length > 0) {
      parts.push('doi: ' + CitationService.doi(article.doi) + '.')
    }
    return parts.join(' ')
  }

  static ieeeBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    }
    return parts.join(' ')
  }

  static ieeeBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.publication.length > 0) {
      parts.push('In ' + article.publication + ',')
    }
    if (article.pages.length > 0) {
      parts.push('pp. ' + article.pages + '.')
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static ieeeConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(confName + ',')
    }
    if (article.pages.length > 0) {
      parts.push('pp. ' + article.pages + ',')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.doi.length > 0) {
      parts.push('doi: ' + CitationService.doi(article.doi) + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static ieeeThesis(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      parts.push((LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "Master's thesis, " : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'Thesis, ' : 'Ph.D. dissertation, ') + school + ',')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  static ieeeWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListIeee(authors) + ',')
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title) + '"')
    }
    if (article.link.length > 0) {
      parts.push(article.link + '.')
    }
    return parts.join(' ')
  }

  // ════════════════════════════════════════════════════════════
  //  ACS — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static acsJournal(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      // formatAuthorListAcs already ends with '.' from last initial, no extra period needed
      parts.push(CitationService.acsEnsurePeriod(CitationService.formatAuthorListAcs(authors)))
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      let journalPart = CitationService.abbreviateJournal(article.publication)
      if (article.year > 0) {
        journalPart += ' ' + article.year.toString()
      }
      if (article.volume.length > 0) {
        journalPart += ', ' + article.volume
      }
      if (article.pages.length > 0) {
        journalPart += ', ' + article.pages
      }
      parts.push(CitationService.sentence(journalPart))
    }
    if (article.doi.length > 0) {
      parts.push('doi: ' + CitationService.doi(article.doi))
    }
    return parts.join(' ')
  }

  static acsEnsurePeriod(authorStr) {
    // formatAuthorListAcs may already end with '.' from last initial; avoid double period
    return authorStr.endsWith('.') ? authorStr : authorStr + '.'
  }

  static acsBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.acsEnsurePeriod(CitationService.formatAuthorListAcs(authors)))
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    }
    return parts.join(' ')
  }

  static acsBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.acsEnsurePeriod(CitationService.formatAuthorListAcs(authors)))
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      const inPart = 'In ' + article.publication
      if (article.pages.length > 0) {
        parts.push(inPart + '; pp ' + article.pages + '.')
      } else {
        parts.push(CitationService.sentence(inPart))
      }
    }
    if (article.publisher.trim().length > 0) {
      const pubYear = article.year > 0 ? ', ' + article.year.toString() : ''
      parts.push(CitationService.sentence(article.publisher.trim() + pubYear))
    }
    return parts.join(' ')
  }

  static acsConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.acsEnsurePeriod(CitationService.formatAuthorListAcs(authors)))
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(confName + ',')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  // ════════════════════════════════════════════════════════════
  //  GB/T 7714 — TYPE-SPECIFIC FORMATTERS
  // ════════════════════════════════════════════════════════════

  static gbtJournal(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    // GB/T 7714 format: Publication, Year, Vol(Issue): Pages.
    let pubStr = ''
    if (article.publication.length > 0) {
      pubStr += article.publication
    }
    if (article.year > 0) {
      pubStr += (pubStr.length > 0 ? ', ' : '') + article.year.toString()
    }
    if (article.volume.length > 0) {
      pubStr += (pubStr.length > 0 ? ', ' : '') + article.volume
      if (article.issue.length > 0) {
        pubStr += '(' + article.issue + ')'
      }
    }
    if (article.pages.length > 0) {
      // GB/T 7714: pages preceded by colon, not comma
      pubStr += (pubStr.length > 0 ? ': ' : '') + article.pages
    }
    if (pubStr.length > 0) {
      parts.push(pubStr)
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtBook(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtBookChapter(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.publication.length > 0) {
      parts.push(article.publication)
    }
    if (article.pages.length > 0) {
      parts.push(article.pages)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtConference(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(confName)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.pages.length > 0) {
      parts.push(article.pages)
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtThesis(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      parts.push(school)
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtReport(article, isOnline) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const institution = article.publisher.trim() || article.publication.trim()
    if (institution.length > 0) {
      parts.push(institution)
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtStandard(article, isOnline) {
    const parts = []
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), isOnline)
    // Standard format: 标准编号, 标题[S].
    // Use publication as standard number if available
    if (article.publication.length > 0) {
      parts.push(article.publication)
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (isOnline && article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(', ') + '.'
  }

  static gbtPatent(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const patentNumber = article.publication.length > 0 ? ': ' + article.publication : ''
    const online = article.link.length > 0
    parts.push(article.title + patentNumber + CitationService.gbtTypeMarker('patent', online))
    if (article.year > 0) parts.push(article.year.toString())
    if (online) parts.push(article.link)
    return CitationService.joinSentences(parts)
  }

  static gbtWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    const marker = '[EB/OL]'
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  // ── Nature ───────────────────────────────────────────────
  static toNature(article, index) {
    const prefix = index >= 0 ? (index + 1).toString() + '. ' : ''
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return prefix + CitationService.natureBook(article)
    }
    if (type === 'bookChapter') {
      return prefix + CitationService.natureBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return prefix + CitationService.natureConference(article)
    }
    if (type === 'thesis') {
      return prefix + CitationService.natureThesis(article)
    }
    if (type === 'webpage') {
      return prefix + CitationService.natureWebpage(article)
    }
    return prefix + CitationService.natureJournal(article)
  }

  static toNatureSingle(article) {
    return CitationService.toNature(article, -1)
  }

  static natureJournal(article) {
    // Nature: J. Smith & J. Doe. Title. Nature 12, 1–10 (2023).
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title) + ' '
    }
    const pubParts = []
    if (article.publication.length > 0) {
      // Nature uses abbreviated journal name
      pubParts.push(CitationService.abbreviateJournal(article.publication))
    }
    if (article.volume.length > 0) {
      pubParts.push(article.volume)
    }
    if (pubParts.length > 0) {
      result += pubParts.join(' ') + ', '
    }
    if (article.pages.length > 0) {
      result += article.pages + ' '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return CitationService.finishOptionalFields(result.trim())
  }

  static natureBook(article) {
    // Nature: J. Smith. Book Title (Publisher, 2023).
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += article.title + ' '
    }
    const pub = article.publisher.trim()
    const year = article.year > 0 ? article.year.toString() : ''
    if (pub.length > 0 || year.length > 0) {
      result += '(' + pub + (pub.length > 0 && year.length > 0 ? ', ' : '') + year + ').'
    }
    return result.trim()
  }

  static natureBookChapter(article) {
    // Nature: J. Smith. Chapter Title. In Book Title (Publisher, 2023).
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title) + ' '
    }
    if (article.publication.length > 0) {
      result += 'In ' + article.publication + ' '
    }
    const pub = article.publisher.trim()
    const year = article.year > 0 ? article.year.toString() : ''
    if (pub.length > 0 || year.length > 0) {
      result += '(' + pub + (pub.length > 0 && year.length > 0 ? ', ' : '') + year + ').'
    }
    return result.trim()
  }

  static natureConference(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title) + ' '
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      result += confName + ' '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return result.trim()
  }

  static natureThesis(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title) + ' '
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0 || article.year > 0) {
      result += '(' + school + (school.length > 0 && article.year > 0 ? ', ' : '') +
        (article.year > 0 ? article.year.toString() : '') + ').'
    }
    return result.trim()
  }

  static natureWebpage(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListNature(authors) + ' '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title) + ' '
    }
    if (article.link.length > 0) {
      result += article.link + ' '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return result.trim()
  }

  /**
   * Nature author format: Smith, J., Doe, J. & Lee, K.
   * Surname first, then initials. Up to 5 authors, then Smith, J. et al.
   */
  static formatAuthorListNature(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length > 5) {
      return authors[0].formatApa() + ' et al.'
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      parts.push(authors[i].formatApa())
    }
    if (parts.length === 1) {
      return parts[0]
    }
    if (parts.length === 2) {
      return parts[0] + ' & ' + parts[1]
    }
    // 3-5: comma-separated with & before last
    return parts.slice(0, parts.length - 1).join(', ') + ' & ' + parts[parts.length - 1]
  }

  // ── AIP ──────────────────────────────────────────────────
  static toAip(article, index) {
    const prefix = index >= 0 ? (index + 1).toString() + '. ' : ''
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return prefix + CitationService.aipBook(article)
    }
    if (type === 'bookChapter') {
      return prefix + CitationService.aipBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return prefix + CitationService.aipConference(article)
    }
    if (type === 'thesis') {
      return prefix + CitationService.aipThesis(article)
    }
    return prefix + CitationService.aipJournal(article)
  }

  static toAipSingle(article) {
    return CitationService.toAip(article, -1)
  }

  static aipJournal(article) {
    // AIP: J. Smith, "Title," Nature 12, 1 (2023).
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListAip(authors) + ', '
    }
    if (article.title.length > 0) {
      result += '"' + article.title + '", '
    }
    if (article.publication.length > 0) {
      result += article.publication + ' '
    }
    if (article.volume.length > 0) {
      result += article.volume + ', '
    }
    if (article.pages.length > 0) {
      result += article.pages + ' '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return CitationService.finishOptionalFields(result.trim())
  }

  static aipBook(article) {
    // AIP: J. Smith, Book Title, 2nd ed. (Publisher, City, 2023).
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListAip(authors) + ', '
    }
    if (article.title.length > 0) {
      result += CitationService.sentence(article.title, ',') + ' '
    }
    const pub = article.publisher.trim()
    const year = article.year > 0 ? article.year.toString() : ''
    if (pub.length > 0 || year.length > 0) {
      result += '(' + pub + (pub.length > 0 && year.length > 0 ? ', ' : '') + year + ').'
    }
    return CitationService.sentence(result.trim().replace(/,$/, ''))
  }

  static aipBookChapter(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListAip(authors) + ', '
    }
    if (article.title.length > 0) {
      result += '"' + article.title + '", '
    }
    if (article.publication.length > 0) {
      result += article.publication + ', '
    }
    const pub = article.publisher.trim()
    const year = article.year > 0 ? article.year.toString() : ''
    if (pub.length > 0 || year.length > 0) {
      result += '(' + pub + (pub.length > 0 && year.length > 0 ? ', ' : '') + year + ').'
    }
    return CitationService.sentence(result.trim().replace(/,$/, ''))
  }

  static aipConference(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListAip(authors) + ', '
    }
    if (article.title.length > 0) {
      result += '"' + article.title + '", '
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      result += confName + ', '
    }
    if (article.pages.length > 0) {
      result += article.pages + ' '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return CitationService.finishOptionalFields(result.trim())
  }

  static aipThesis(article) {
    const authors = CitationService.getAuthors(article)
    let result = ''
    if (authors.length > 0) {
      result += CitationService.formatAuthorListAip(authors) + ', '
    }
    if (article.title.length > 0) {
      result += '"' + article.title + '", '
    }
    result += LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "Master's thesis, " : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'Thesis, ' : 'Ph.D. thesis, '
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      result += school + ', '
    }
    if (article.year > 0) {
      result += '(' + article.year.toString() + ').'
    }
    return CitationService.finishOptionalFields(result.trim())
  }

  /**
   * AIP author format: J. Smith, K. Doe, and L. Lee (IEEE-like initials, all listed)
   */
  static formatAuthorListAip(authors) {
    if (authors.length === 0) {
      return ''
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      parts.push(authors[i].formatIeee())
    }
    if (parts.length === 1) {
      return parts[0]
    }
    if (parts.length === 2) {
      return parts[0] + ' and ' + parts[1]
    }
    return parts.slice(0, parts.length - 1).join(', ') + ', and ' + parts[parts.length - 1]
  }

  // ── AMA ──────────────────────────────────────────────────
  static toAma(article, index) {
    const prefix = index >= 0 ? (index + 1).toString() + '. ' : ''
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return prefix + CitationService.amaBook(article)
    }
    if (type === 'bookChapter') {
      return prefix + CitationService.amaBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return prefix + CitationService.amaConference(article)
    }
    if (type === 'thesis') {
      return prefix + CitationService.amaThesis(article)
    }
    if (type === 'report') {
      return prefix + CitationService.amaReport(article)
    }
    if (type === 'webpage') {
      return prefix + CitationService.amaWebpage(article)
    }
    return prefix + CitationService.amaJournal(article)
  }

  static toAmaSingle(article) {
    return CitationService.toAma(article, -1)
  }

  static amaJournal(article) {
    // AMA: Smith J. Title. Nature. 2023;12(3):1-10.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) parts.push(CitationService.sentence(article.title))
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence(CitationService.abbreviateJournal(article.publication)))
    }
    const year = article.year > 0 ? article.year.toString() : ''
    let details = CitationService.volumeIssue(article)
    if (article.pages.length > 0) details += (details.length > 0 ? ':' : '') + article.pages
    if (year.length > 0 || details.length > 0) {
      parts.push(CitationService.sentence(year + (year.length > 0 && details.length > 0 ? ';' : '') + details))
    }
    if (article.doi.length > 0) parts.push('doi:' + CitationService.doi(article.doi))
    else if (article.link.length > 0) parts.push(article.link)
    return parts.join(' ')
  }

  static addAmaImprint(parts, publisher, year) {
    const fields = []
    if (publisher.trim()) fields.push(publisher.trim())
    if (year > 0) fields.push(year.toString())
    if (fields.length > 0) parts.push(CitationService.sentence(fields.join('; ')))
  }

  static amaBook(article) {
    // AMA: Smith J, Doe J. Book Title. 2nd ed. Publisher; 2023.
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    CitationService.addAmaImprint(parts, article.publisher, article.year)
    return parts.join(' ')
  }

  static amaBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publication.length > 0) {
      parts.push(CitationService.sentence('In: ' + article.publication))
    }
    CitationService.addAmaImprint(parts, article.publisher, article.year)
    return parts.join(' ')
  }

  static amaConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(CitationService.sentence('In: ' + confName))
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    if (article.pages.length > 0) {
      parts.push('p. ' + article.pages + '.')
    }
    return parts.join(' ')
  }

  static amaThesis(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    parts.push(LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "[master's thesis]." : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? '[thesis].' : '[dissertation].')
    const school = article.publisher.trim() || article.publication.trim()
    CitationService.addAmaImprint(parts, school, article.year)
    return parts.join(' ')
  }

  static amaReport(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    // Imported reports may store the issuing institution in either field.
    const institution = article.publisher.trim() || article.publication.trim()
    const imprint = []
    if (institution.length > 0) imprint.push(institution)
    if (article.year > 0) imprint.push(article.year.toString())
    const series = article.publication.trim()
    if (series.length > 0 && series !== institution) parts.push(CitationService.sentence(series))
    if (imprint.length > 0) parts.push(CitationService.sentence(imprint.join('; ')))
    let details = CitationService.volumeIssue(article)
    if (article.pages.length > 0) details += (details.length > 0 ? ':' : '') + article.pages
    if (details.length > 0) parts.push(CitationService.sentence(details))
    if (article.doi.length > 0) {
      parts.push('doi:' + CitationService.doi(article.doi))
    } else if (article.link.length > 0) {
      parts.push(article.link)
    }
    return parts.join(' ')
  }

  static amaWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListAma(authors) + '.')
    }
    if (article.title.length > 0) {
      parts.push(CitationService.sentence(article.title))
    }
    if (article.publisher.trim().length > 0) {
      parts.push(CitationService.sentence(article.publisher.trim()))
    }
    if (article.link.length > 0) {
      parts.push(article.link + '.')
    }
    if (article.year > 0) {
      parts.push('Accessed ' + article.year.toString() + '.')
    }
    return parts.join(' ')
  }

  /**
    * AMA author format: Smith J, Doe J, Lee K, et al.
    * Surname first, initials without periods, no space between initials.
    * 6+ authors: first 3 + et al.
    */
  static formatAuthorListAma(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length >= 6) {
      const parts = []
      for (let i = 0; i < 3; i++) {
        parts.push(CitationService.formatAmaAuthor(authors[i]))
      }
      return parts.join(', ') + ', et al'
    }
    const parts = []
    for (let i = 0; i < authors.length; i++) {
      parts.push(CitationService.formatAmaAuthor(authors[i]))
    }
    return parts.join(', ')
  }

  static formatAmaAuthor(a) {
    if (a.isChinese()) {
      return a.literal
    }
    if (a.isOrganization) {
      return a.literal
    }
    const family = a.family
    const initials = AuthorName.getInitials(a.given, false, false)
    if (initials.length === 0) {
      return family
    }
    return family + ' ' + initials
  }

  // ── Chicago Notes ────────────────────────────────────────
  static toChicagoNotes(article, index) {
    const noteNum = index >= 0 ? (index + 1).toString() + '. ' : ''
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return noteNum + CitationService.chicagoNotesBook(article)
    }
    if (type === 'bookChapter') {
      return noteNum + CitationService.chicagoNotesBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return noteNum + CitationService.chicagoNotesConference(article)
    }
    if (type === 'thesis') {
      return noteNum + CitationService.chicagoNotesThesis(article)
    }
    return noteNum + CitationService.chicagoNotesJournal(article)
  }

  static toChicagoNotesSingle(article) {
    return CitationService.toChicagoNotes(article, -1)
  }

  static chicagoNotesJournal(article) {
    // Chicago Notes: John Smith, "Title," Nature 12, no. 3 (2023): 1–10.
    const authors = CitationService.getAuthors(article)
    const parts = []
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoNotes(authors))
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    // Build publication string: Journal Vol, no. Issue (Year): Pages.
    let pubStr = ''
    if (article.publication.length > 0) {
      // Chicago Notes uses full journal name, NOT abbreviated
      pubStr += article.publication
    }
    if (article.volume.length > 0) {
      pubStr += (pubStr.length > 0 ? ' ' : '') + article.volume
    }
    if (article.issue.length > 0) {
      // Chicago Notes: "12, no. 3" — comma before "no."
      pubStr += (pubStr.length > 0 ? ', ' : '') + 'no. ' + article.issue
    }
    if (article.year > 0) {
      pubStr += (pubStr.length > 0 ? ' ' : '') + '(' + article.year.toString() + ')'
    }
    if (article.pages.length > 0) {
      pubStr += (pubStr.length > 0 ? ': ' : '') + article.pages
    }
    if (pubStr.length > 0) {
      parts.push(CitationService.sentence(pubStr))
    }
    return parts.join(' ')
  }

  static chicagoNotesBook(article) {
    // Chicago Notes: John Smith, Book Title (Publisher, 2023).
    const authors = CitationService.getAuthors(article)
    const parts = []
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoNotes(authors))
    }
    if (article.title.length > 0) {
      parts.push(article.title.trimEnd())
    }
    if (article.publisher.trim().length > 0 || article.year > 0) {
      const pub = article.publisher.trim()
      const year = article.year > 0 ? article.year.toString() : ''
      const details = '(' + pub + (pub.length > 0 && year.length > 0 ? ', ' : '') + year + ').'
      if (article.title.length > 0) {
        const last = parts.length - 1
        parts[last] = CitationService.sentence(parts[last], ',') + ' ' + details
      } else {
        parts.push(details)
      }
    }
    return parts.join(', ')
  }

  static chicagoNotesBookChapter(article) {
    const authors = CitationService.getAuthors(article)
    const parts = []
    if (authors.length > 0) parts.push(CitationService.formatAuthorListChicagoNotes(authors))
    const details = []
    if (article.publication.trim()) details.push('In ' + article.publication.trim())
    const pub = article.publisher.trim()
    const year = article.year > 0 ? article.year.toString() : ''
    if (pub || year) details.push('(' + pub + (pub && year ? ', ' : '') + year + ')')
    const tail = CitationService.sentence(details.join(', '))
    if (article.title.trim()) {
      const title = CitationService.sentence(article.title.trim(), tail ? ',' : '.')
      parts.push('"' + title + '"' + (tail ? ' ' + tail : ''))
    } else if (tail) {
      parts.push(tail)
    }
    return parts.join(', ')
  }

  static chicagoNotesConference(article) {
    const authors = CitationService.getAuthors(article)
    const parts = []
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoNotes(authors))
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push(CitationService.sentence(confName))
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return parts.join(' ')
  }

  static chicagoNotesThesis(article) {
    const authors = CitationService.getAuthors(article)
    const parts = []
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListChicagoNotes(authors))
    }
    if (article.title.length > 0) {
      parts.push('"' + CitationService.sentence(article.title, ',') + '"')
    }
    const school = article.publisher.trim() || article.publication.trim()
    parts.push(LiteratureItem.canonicalType(article.itemType) === 'mastersthesis' ? "Master's thesis," : LiteratureItem.canonicalType(article.itemType) === 'unclassifiedThesis' ? 'Thesis,' : 'Ph.D. diss.,')
    if (school.length > 0) {
      parts.push(school + ',')
    }
    if (article.year > 0) {
      parts.push(article.year.toString() + '.')
    }
    return CitationService.finishOptionalFields(parts.join(' '))
  }

  /**
   * Chicago Notes author format: John Smith (first name first)
   * 1 author: John Smith
   * 2 authors: John Smith and Jane Doe
   * 3+ authors: John Smith et al.
   */
  static formatAuthorListChicagoNotes(authors) {
    if (authors.length === 0) {
      return ''
    }
    if (authors.length === 1) {
      // Chicago Notes: First author "Last, First"
      return authors[0].formatChicagoBib()
    }
    if (authors.length === 2) {
      // Chicago Notes: "Last, First, and First Last"
      return authors[0].formatChicagoBib() + ', and ' + authors[1].formatMlaSubsequent()
    }
    if (authors.length === 3) {
      // Chicago Notes: "Last, First, First Last, and First Last"
      return authors[0].formatChicagoBib() + ', ' + authors[1].formatMlaSubsequent() + ', and ' + authors[2].formatMlaSubsequent()
    }
    // 4+ authors: first author + et al.
    return authors[0].formatChicagoBib() + ' et al.'
  }

  // ── GB/T 7714 Author-Date ────────────────────────────────
  static toGbtAuthorDate(article) {
    const type = CitationService.citationType(article)
    if (type === 'book') {
      return CitationService.gbtAuthorDateBook(article)
    }
    if (type === 'bookChapter') {
      return CitationService.gbtAuthorDateBookChapter(article)
    }
    if (type === 'conferencePaper') {
      return CitationService.gbtAuthorDateConference(article)
    }
    if (type === 'thesis') {
      return CitationService.gbtAuthorDateThesis(article)
    }
    if (type === 'webpage') {
      return CitationService.gbtAuthorDateWebpage(article)
    }
    if (type === 'report') {
      return CitationService.gbtAuthorDateReport(article)
    }
    return CitationService.gbtAuthorDateJournal(article)
  }

  static gbtAuthorDateJournal(article) {
    // GB/T Author-Date: 张三. 2023. 示例论文[J]. 自然, 12(3): 1-10.
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), article.link.length > 0)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    let source = article.publication
    const volume = CitationService.volumeIssue(article)
    if (volume.length > 0) source += (source.length > 0 ? ', ' : '') + volume
    if (article.pages.length > 0) source += (source.length > 0 ? ': ' : '') + article.pages
    if (source.length > 0) parts.push(source)
    if (article.link.length > 0) parts.push(article.link)
    else if (article.doi.length > 0) parts.push('DOI:' + CitationService.doi(article.doi))
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateBook(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), false)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.publisher.trim().length > 0) {
      const place = '' // No place field in LiteratureItem
      if (place.length > 0) {
        parts.push(place + ': ' + article.publisher.trim())
      } else {
        parts.push(article.publisher.trim())
      }
    }
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateBookChapter(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), false)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.publication.length > 0) {
      parts.push('// ' + article.publication)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.pages.length > 0) {
      parts.push(article.pages)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateConference(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), false)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const confName = article.conference.length > 0 ? article.conference : article.publication
    if (confName.length > 0) {
      parts.push('//' + confName)
    }
    if (article.publisher.trim().length > 0) {
      parts.push(article.publisher.trim())
    }
    if (article.pages.length > 0) {
      parts.push(article.pages)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateThesis(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), false)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const school = article.publisher.trim() || article.publication.trim()
    if (school.length > 0) {
      parts.push(school)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateReport(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = CitationService.gbtTypeMarker(CitationService.citationType(article), false)
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    const institution = article.publisher.trim() || article.publication.trim()
    if (institution.length > 0) {
      parts.push(institution)
    }
    return CitationService.joinSentences(parts)
  }

  static gbtAuthorDateWebpage(article) {
    const parts = []
    const authors = CitationService.getAuthors(article)
    const marker = '[EB/OL]'
    if (authors.length > 0) {
      parts.push(CitationService.formatAuthorListGbt(authors))
    }
    if (article.year > 0) {
      parts.push(article.year.toString())
    }
    if (article.title.length > 0) {
      parts.push(article.title + marker)
    } else {
      parts.push(marker)
    }
    if (article.link.length > 0) {
      parts.push(article.link)
    }
    return CitationService.joinSentences(parts)
  }

  // Preserve the original identifiers for existing libraries and CSL JSON.
  static makeCiteKey(article) {
    if (article.author.length > 0) {
      const authors = AuthorName.parseAuthors(article.author)
      if (authors.length > 0) {
        const firstAuthorFamily = authors[0].family.replace(new RegExp('[^a-zA-Z]', 'g'), '').toLowerCase()
        if (firstAuthorFamily.length > 0 && article.year > 0) {
          // Add first title keyword
          const titleWords = article.title.split(new RegExp('\\s+'))
          let titleKeyword = ''
          for (let i = 0; i < titleWords.length; i++) {
            const word = titleWords[i].replace(new RegExp('[^a-zA-Z]', 'g'), '').toLowerCase()
            if (word.length > 2) {
              titleKeyword = word
              break
            }
          }
          return firstAuthorFamily + article.year.toString() + (titleKeyword.length > 0 ? titleKeyword : '')
        }
        if (firstAuthorFamily.length > 0) {
          return firstAuthorFamily + article.id.toString()
        }
      }
    }
    return 'cite' + article.id.toString()
  }

  static formatSingle(article, formatIndex, index,
    useAbbrev = false, cslId = '') {
    switch (formatIndex) {
      case 0: return CitationService.toBibtex(article, useAbbrev)
      case 1: return CitationService.toApa(article)
      case 2: return CitationService.toMla(article)
      case 3: return CitationService.toChicago(article)
      case 4: return CitationService.toHarvard(article)
      case 5: return CitationService.toVancouver(article)
      case 6: return CitationService.toIeeeWithIndex(article, index)
      case 7: return CitationService.toAcs(article)
      case 8: return CitationService.toGbt7714(article)
      case 9: return CitationService.toRis(article, useAbbrev)
      case 10: return CitationService.toEndnoteXml(article, useAbbrev)
      case 11: return CitationService.toCslJson(article, useAbbrev, cslId)
      case 12: return CitationService.toRefer(article, useAbbrev)
      case 13: return CitationService.toRefWorks(article, useAbbrev)
      case 14: return CitationService.toMods(article, useAbbrev)
      case 15: return CitationService.toCoins(article, useAbbrev)
      case 16: return CitationService.toPlainText(article, index)
      case 17: return CitationService.toNature(article, index)
      case 18: return CitationService.toAip(article, index)
      case 19: return CitationService.toAma(article, index)
      case 20: return CitationService.toChicagoNotes(article, index)
      case 21: return CitationService.toGbtAuthorDate(article)
      default: return ''
    }
  }
}

module.exports = CitationService
