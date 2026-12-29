'use strict'
// Ported from Citeora 2.5.1, services/BibtexParser.ets (AGPL-3.0).
const LiteratureItem = require('./LiteratureItem.cjs')

/** One input record. The ordinal and line are from the original file, before
 * invalid or duplicate entries are removed from the publication queue. */
class BibtexReview {
  ordinal = 0
  line = 0
  source = ''
  sourceStart = 0
  sourceEnd = 0
  issue = ''
  allowUntitled = false
  duplicateOf = 0
  existing = 0
  matched = null
  decision = ''
  article = new LiteratureItem()

  choice(include) {
    if (this.issue) return 'skip'
    if (this.decision === 'skip') return 'skip'
    if (this.duplicateOf || this.existing) {
      if (this.decision === 'keep' && !this.article.doi.trim()) return 'keep'
      if (this.existing && (this.decision === 'link' || include)) return 'link'
      return 'skip'
    }
    return 'new'
  }

  // Match the library fallback (whitespace, case, author, year), then
  // distinguish different nonempty URLs in the batch index.
  weakKey() {
    const title = this.article.title.trim().replace(/\s+/g, ' ').toLowerCase()
    const author = this.article.author.trim().replace(/\s+/g, ' ').toLowerCase()
    return JSON.stringify([title, author, this.article.year])
  }

  sameReview(other) {
    return this.existing === other.existing && this.duplicateOf === other.duplicateOf &&
      this.issue === other.issue && JSON.stringify(this.article) === JSON.stringify(other.article) &&
      JSON.stringify(this.matched) === JSON.stringify(other.matched)
  }
}

class BibtexBlock {
  start = 0
  open = 0
  close = -1
  line = 1
  kind = ''
  depth = 0
  quoted = false
}

class BibtexParser {
  /**
   * Quick check: does the input look like BibTeX text?
   * Detects patterns like @article{, @book{, @inproceedings{, etc.
   */
  static looksLikeBibtex(input) {
    const trimmed = input.trim()
    if (trimmed.length < 5) {
      return false
    }
    if (!trimmed.startsWith('@') && !trimmed.startsWith('%')) return false
    const blocks = BibtexParser.blocks(BibtexParser.normalizedSource(trimmed))
    let end = -1
    for (const entry of blocks) {
      if (entry.start <= end) continue
      end = entry.close
      if (entry.kind !== 'comment' && entry.kind !== 'string' && entry.kind !== 'preamble') return true
    }
    return false
  }

  /**
   * Parse a single BibTeX entry string into a LiteratureItem.
   * Input should be a single @type{key, fields} block.
   */
  static parse(bibtex, review,
    macros = new Map()) {
    const article = new LiteratureItem()

    const typeEnd = bibtex.indexOf('{')
    if (typeEnd < 0) {
      return article
    }
    const entryType = bibtex.substring(0, typeEnd).trim().replace(/^@\s*/, '').toLowerCase()

    // Map BibTeX entry type to itemType
    if (entryType === 'article') {
      article.itemType = 'journalArticle'
    } else if (entryType === 'inproceedings' || entryType === 'conference') {
      article.itemType = 'conferencePaper'
    } else if (entryType === 'book') {
      article.itemType = 'book'
    } else if (entryType === 'phdthesis' || entryType === 'mastersthesis') {
      article.itemType = entryType === 'mastersthesis' ? 'mastersthesis' : 'thesis'
    } else if (entryType === 'patent') {
      article.itemType = 'patent'
    } else if (entryType === 'techreport') {
      article.itemType = 'report'
    } else if (entryType === 'inbook' || entryType === 'incollection') {
      article.itemType = 'bookChapter'
    } else {
      // Preserve source kinds such as online, dataset and misc for re-export.
      article.itemType = /^[a-z]+$/.test(entryType) ? entryType : 'misc'
    }

    const bodyStart = typeEnd + 1
    const bodyEnd = bibtex.lastIndexOf('}')
    if (bodyEnd <= bodyStart) {
      return article
    }
    const body = bibtex.substring(bodyStart, bodyEnd)
    // Only the token before the first comma is the citation key. A field
    // named "key" is BibTeX sorting metadata and must not replace it.
    const separator = body.indexOf(',')
    const key = separator > 0 ? body.substring(0, separator).trim() : ''
    if (LiteratureItem.validBibKey(key)) {
      article.bibKey = key
      article.bibKeyLocked = true
    }

    const fields = BibtexParser.extractFields(body.slice(separator + 1), review, macros)

    if (entryType === 'thesis') {
      const degree = BibtexParser.cleanField(fields['type'])
      article.itemType = /master|mathesis|硕士/i.test(degree) ? 'mastersthesis' :
        /ph\.?d|doctor|博士/i.test(degree) ? 'thesis' : 'unclassifiedThesis'
    }
    article.title = BibtexParser.cleanField(fields['title'])
    article.author = BibtexParser.formatAuthors(BibtexParser.cleanField(fields['author']))
    article.publication = BibtexParser.cleanField(fields['journal']) ||
      BibtexParser.cleanField(fields['journaltitle']) ||
      BibtexParser.cleanField(fields['booktitle'])
    article.doi = BibtexParser.cleanField(fields['doi']).replace(/^(?:(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)\s*)+/i, '')
    article.keywords = BibtexParser.cleanField(fields['keywords'])
    article.place = BibtexParser.cleanField(fields['address']) || BibtexParser.cleanField(fields['location'])
    article.edition = BibtexParser.cleanField(fields['edition']) || BibtexParser.cleanField(fields['version'])
    article.accessDate = BibtexParser.cleanField(fields['urldate'])
    article.volume = BibtexParser.cleanField(fields['volume'])
    article.issue = BibtexParser.cleanField(fields['number']) || BibtexParser.cleanField(fields['issue'])
    article.pages = BibtexParser.cleanField(fields['pages'])
    const institution = BibtexParser.cleanField(fields[entryType === 'techreport' ? 'institution' : 'school'])
    article.publisher = institution || BibtexParser.cleanField(fields['publisher'])
    if ((entryType === 'patent' || entryType === 'standard') && !article.publication) article.publication = article.issue
    article.conference = BibtexParser.cleanField(fields['eventtitle']) || BibtexParser.cleanField(fields['booktitle'])

    // BibTeX pages use -- for ranges; normalize to single -
    if (article.pages.indexOf('--') >= 0) {
      article.pages = article.pages.replace(/--/g, '-')
    }

    const yearStr = BibtexParser.cleanField(fields['year']) ||
      (BibtexParser.cleanField(fields['date']).match(/^\d{4}(?=-|$)/)?.[0] ?? '')
    if (yearStr.length > 0) {
      const yearNum = parseInt(yearStr, 10)
      if ((!review || /^\d{1,4}$/.test(yearStr)) && yearNum > 0) {
        article.year = yearNum
      } else if (review) {
        review.issue = 'year'
      }
    }

    const abstractText = BibtexParser.cleanField(fields['abstract']) ||
      BibtexParser.cleanField(fields['abstractnote'])
    if (abstractText.length > 0) {
      article.summary = abstractText
    }

    // URL from url or howpublished field
    const urlField = BibtexParser.cleanField(fields['url']) ||
      BibtexParser.cleanField(fields['howpublished'])
    if (urlField.length > 0 && article.link.length === 0) {
      article.link = urlField
    }

    if (article.doi.length > 0 && article.link.length === 0) {
      article.link = 'https://doi.org/' + article.doi
    }
    return article
  }

  static parseMultiple(bibtexText) {
    return BibtexParser.inspect(bibtexText).filter((row) => !row.issue)
      .map((row) => row.article)
  }

  /** Index candidate delimiters once. A complete outer block owns its nested
   * content (including @comment). If the outer block never closes, the next
   * complete record is still recoverable, without rescanning a malformed tail. */
  static blocks(text) {
    const entries = []
    const pending = []
    let depth = 0
    let line = 1
    for (let at = 0; at < text.length; at++) {
      const ch = text.charAt(at)
      if (ch === '\n') line++
      if (ch === '\\' && text.charAt(at + 1) !== '\n') {
        at++
        continue
      }
      if (ch === '@' && (!at || /[\s})]/.test(text.charAt(at - 1)))) {
        let typeStart = at + 1
        while (/[ \t]/.test(text.charAt(typeStart))) typeStart++
        let typeEnd = typeStart
        while (/[a-z]/i.test(text.charAt(typeEnd))) typeEnd++
        if (typeEnd === typeStart) continue
        let open = typeEnd
        while (/\s/.test(text.charAt(open))) open++
        const block = new BibtexBlock()
        block.start = at
        block.line = line
        block.open = open
        block.depth = depth
        block.kind = text.slice(typeStart, typeEnd).toLowerCase()
        if (text.charAt(open) === '{' || text.charAt(open) === '(') {
          entries.push(block)
          pending.push(block)
        } else if (/^(article|book|inproceedings|misc|techreport|incollection|inbook|conference|phdthesis|mastersthesis|patent|online|thesis|report|dataset|software|booklet|proceedings|unpublished|manual|standard|webpage)$/.test(block.kind)) {
          entries.push(block)
        }
        continue
      }
      if (ch === '{') depth++
      if (ch === '}') depth = Math.max(0, depth - 1)
      const entry = pending[pending.length - 1]
      if (entry && entry.depth === depth && text.charAt(entry.open) === '(' && ch === '"') {
        entry.quoted = !entry.quoted
      }
      if (entry && entry.depth === depth &&
        ((ch === '}' && text.charAt(entry.open) === '{') ||
          (ch === ')' && text.charAt(entry.open) === '(' && !entry.quoted))) {
        entry.close = at
        pending.pop()
      }
    }
    return entries
  }

  static normalizedSource(input) {
    return input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^[ \t]*%[^\n]*/gm, '')
  }

  static recordSource(input, row) {
    return BibtexParser.normalizedSource(input).slice(row.sourceStart, row.sourceEnd)
  }

  static correctRecord(input, row, replacement) {
    const text = BibtexParser.normalizedSource(input)
    const next = text.slice(0, row.sourceStart) + replacement.trim() + '\n' + text.slice(row.sourceEnd)
    // Reject edits swallowing neighbouring records or injecting extra entries.
    const before = BibtexParser.inspect(text)
    const after = BibtexParser.inspect(next)
    if (before.length !== after.length || !after[row.ordinal - 1] || after[row.ordinal - 1].issue ||
      !after[row.ordinal - 1].article.title) return ''
    for (let i = 0; i < before.length; i++) {
      if (i !== row.ordinal - 1 && !before[i].sameReview(after[i])) return ''
    }
    return next
  }

  static retrySource(input, rows) {
    // Keep macros, comments and full-sized error records in source order.
    let cursor = 0
    const text = BibtexParser.normalizedSource(input)
    const parts = []
    for (const row of rows) {
      parts.push(text.slice(cursor, row.sourceStart))
      if (row.issue) parts.push(text.slice(row.sourceStart, row.sourceEnd))
      cursor = row.sourceEnd
    }
    parts.push(text.slice(cursor))
    return parts.join('')
  }

  static inspect(input) {
    const text = BibtexParser.normalizedSource(input)
    const entries = BibtexParser.blocks(text)
    const report = []
    const macros = new Map()
    let expanded = 0
    let end = -1
    for (let i = 0; i < entries.length; i++) {
      const block = entries[i]
      if (block.start <= end) continue
      if (block.close >= 0) end = block.close
      if (block.kind === 'comment' || block.kind === 'preamble') continue
      if (block.kind === 'string') {
        if (block.close >= 0) {
          const definition = new BibtexReview()
          const values = BibtexParser.extractFields(text.slice(block.open + 1, block.close), definition, macros)
          if (!definition.issue) {
            for (const key of Object.keys(values)) {
              expanded += values[key].length
              if (expanded > 4194304) throw new Error('BibTeX macros too large')
              macros.set(key, values[key])
            }
          }
        }
        continue
      }
      const row = new BibtexReview()
      row.ordinal = report.length + 1
      row.line = block.line
      const stop = block.close >= 0 ? block.close + 1 : entries[i + 1]?.start ?? text.length
      row.sourceStart = block.start
      row.sourceEnd = stop
      row.source = text.slice(block.start, Math.min(stop, block.start + 1200)).trimEnd()
      if (block.close < 0) {
        row.issue = text.charAt(block.open) === '{' || text.charAt(block.open) === '(' ? 'unclosed' : 'opening'
      } else {
        row.article = BibtexParser.parse('@' + block.kind + '{' + text.slice(block.open + 1, block.close) + '}', row, macros)
        if (macros.size) {
          expanded += JSON.stringify(row.article).length
          if (expanded > 33554432) throw new Error('BibTeX expansion too large')
        }
        if (!row.issue && !row.article.title && !row.article.author) row.issue = 'empty'
      }
      report.push(row)
    }
    return report
  }

  static extractFields(body, review,
    macros) {
    const fields = Object.create(null)
    let pos = 0

    while (pos < body.length) {
      while (pos < body.length && (body.charAt(pos) === ' ' || body.charAt(pos) === ',' ||
        body.charAt(pos) === '\n' || body.charAt(pos) === '\r' || body.charAt(pos) === '\t')) {
        pos++
      }
      if (pos >= body.length) {
        break
      }

      const keyStart = pos
      while (pos < body.length && body.charAt(pos) !== '=' && body.charAt(pos) !== ',' &&
        body.charAt(pos) !== '\n' && body.charAt(pos) !== '}') {
        pos++
      }
      if (pos >= body.length || body.charAt(pos) !== '=') {
        // Stray delimiters in malformed metadata must still consume input.
        pos++
        continue
      }

      const key = body.substring(keyStart, pos).trim().toLowerCase()
      pos++

      while (pos < body.length && /\s/.test(body.charAt(pos))) {
        pos++
      }
      if (pos >= body.length) {
        break
      }

      let value = ''
      // Preserve whitespace inside quoted/braced pieces. Only an unquoted
      // hash separates pieces, and macro names are case-insensitive.
      while (true) {
        while (pos < body.length && /\s/.test(body.charAt(pos))) pos++
        const first = body.charAt(pos)
        if (pos >= body.length || first === ',' || first === '#' || first === '}') {
          if (review) review.issue = 'unclosed'
          break
        }
        let piece = ''
        if (first === '{') {
          const stop = BibtexParser.findMatchingBrace(body, pos)
          if (stop < 0) {
            if (review) review.issue = 'unclosed'
            pos = body.length
            break
          }
          piece = body.slice(pos + 1, stop)
          pos = stop + 1
        } else if (first === '"') {
          const start = ++pos
          let depth = 0
          while (pos < body.length) {
            const ch = body.charAt(pos)
            if (ch === '\\' && pos + 1 < body.length) pos++
            else if (ch === '{') depth++
            else if (ch === '}' && depth) depth--
            else if (ch === '"' && !depth) break
            pos++
          }
          if (pos >= body.length && review) review.issue = 'quote'
          piece = body.slice(start, pos)
          pos++
        } else {
          const start = pos
          while (pos < body.length && !/[,#}\n\r]/.test(body.charAt(pos))) pos++
          const token = body.slice(start, pos).trim()
          piece = macros.get(token.toLowerCase()) ?? token
        }
        if (value.length + piece.length > 1048576) throw new Error('BibTeX field too large')
        value += piece
        while (pos < body.length && /\s/.test(body.charAt(pos))) pos++
        if (body.charAt(pos) !== '#') break
        pos++
      }

      if (key.length > 0) {
        fields[key] = value
      }
    }

    return fields
  }

  static cleanField(value) {
    if (value === undefined || value === null || value.length === 0) {
      return ''
    }
    // Decode literal braces only after removing the case-protection group.
    const cleaned = BibtexParser.unwrapBraces(BibtexParser.removeBracedCommands(value))
    return BibtexParser.unescapeLatex(cleaned).trim()
  }

  static removeBracedCommands(s) {
    let result = ''
    let i = 0
    while (i < s.length) {
      if (s.charAt(i) === '{' && i + 4 < s.length && s.charAt(i + 1) === '\\' &&
        /[a-z]/i.test(s.charAt(i + 2)) && !s.startsWith('\\textbackslash{}', i + 1)) {
        let j = i + 2
        while (j < s.length && j < i + 5 && s.charAt(j) !== '}' && s.charAt(j) !== ' ') {
          j++
        }
        let end = s.indexOf('}', j)
        if (end >= 0) {
          i = end + 1
          continue
        }
      }
      result += s.charAt(i)
      i++
    }
    return result
  }

  static unwrapBraces(s) {
    let result = ''
    let i = 0
    while (i < s.length) {
      if (s.startsWith('\\textbackslash{}', i)) {
        result += '\\textbackslash{}'
        i += '\\textbackslash{}'.length
        continue
      }
      if (s.charAt(i) === '\\' && i + 1 < s.length) {
        result += s.slice(i, i + 2)
        i += 2
        continue
      }
      if (s.charAt(i) === '{') {
        const closeIdx = BibtexParser.findMatchingBrace(s, i)
        if (closeIdx > i) {
          for (let k = i + 1; k < closeIdx; k++) {
            result += s.charAt(k)
          }
          i = closeIdx + 1
          continue
        }
      }
      result += s.charAt(i)
      i++
    }
    return result
  }

  static findMatchingBrace(s, openIdx) {
    let depth = 0
    for (let i = openIdx; i < s.length; i++) {
      if (s.charAt(i) === '\\') {
        i++
      } else if (s.charAt(i) === '{') {
        depth++
      } else if (s.charAt(i) === '}') {
        depth--
        if (depth === 0) {
          return i
        }
      }
    }
    return -1
  }

  static unescapeLatex(s) {
    let result = ''
    let i = 0
    while (i < s.length) {
      if (s.charAt(i) === '\\' && i + 1 < s.length) {
        const next = s.charAt(i + 1)
        if (s.startsWith('\\textbackslash{}', i)) {
          result += '\\'
          i += '\\textbackslash{}'.length
          continue
        }
        if (next === '{' || next === '}' || next === '&' || next === '%' || next === '$' || next === '#' || next === '_') {
          result += next
          i += 2
          continue
        } else if (next === '~') {
          result += ' '
          i += 2
          continue
        } else if (next === '"' || next === '\'' || next === '`') {
          if (i + 2 < s.length) {
            result += s.charAt(i + 2)
            i += 3
            continue
          }
        }
      }
      result += s.charAt(i)
      i++
    }
    return result
  }

  static formatAuthors(authorStr) {
    if (authorStr.length === 0) {
      return ''
    }

    // Step 1: Try splitting by " and " (standard BibTeX convention)
    const andParts = BibtexParser.splitByAnd(authorStr)
    if (andParts.length > 1) {
      // Standard BibTeX: "Family1, Given1 and Family2, Given2"
      const names = []
      for (let i = 0; i < andParts.length; i++) {
        const normalized = BibtexParser.normalizeAuthorName(andParts[i].trim())
        if (normalized.length > 0) {
          names.push(normalized)
        }
      }
      return names.join('; ')
    }

    // Step 2: No "and" found — try smart comma splitting
    // Many non-standard BibTeX entries use commas to separate authors:
    // "Teng Wang, Guoliang Chen, Jingxue Bi, ..."
    // vs standard: "Wang, Teng and Chen, Guoliang and Bi, Jingxue"
    const smartParts = BibtexParser.smartCommaSplitAuthors(authorStr)
    if (smartParts.length > 1) {
      const names = []
      for (let i = 0; i < smartParts.length; i++) {
        const normalized = BibtexParser.normalizeAuthorName(smartParts[i].trim())
        if (normalized.length > 0) {
          names.push(normalized)
        }
      }
      return names.join('; ')
    }

    // Step 3: Single author — normalize name
    return BibtexParser.normalizeAuthorName(authorStr.trim())
  }

  /**
   * Split author string by " and " (standard BibTeX convention).
   */
  static splitByAnd(authorStr) {
    const lower = authorStr.toLowerCase()
    if (lower.indexOf(' and ') < 0) {
      return [authorStr]
    }
    const parts = []
    let remaining = authorStr
    while (remaining.length > 0) {
      const idx = remaining.toLowerCase().indexOf(' and ')
      if (idx < 0) {
        parts.push(remaining.trim())
        break
      }
      parts.push(remaining.substring(0, idx).trim())
      remaining = remaining.substring(idx + 5)
    }
    return parts
  }

  /**
   * Smart comma splitting for BibTeX author lists without "and".
   *
   * In standard BibTeX, commas within an author field separate "Family, Given":
   *   "Smith, John and Doe, Jane" → 2 authors with Family/Given inversion
   *
   * But non-standard entries use commas as author separators:
   *   "Teng Wang, Guoliang Chen, Jingxue Bi" → 3 authors in "Given Family" format
   *
   * Heuristic: split by commas, then check if the parts alternate between
   * family names and given names (standard) or are standalone full names (non-standard).
   */
  static smartCommaSplitAuthors(authorStr) {
    const rawParts = authorStr.split(',')

    // Only 2 parts: could be "Family, Given" (one author)
    if (rawParts.length <= 2) {
      return [authorStr]
    }

    // Try alternating "Family, Given" interpretation
    // e.g. "Wang, Teng, Chen, Guoliang" → ["Wang, Teng", "Chen, Guoliang"]
    const paired = []
    let allPairsValid = true
    let i = 0
    while (i < rawParts.length) {
      const part1 = rawParts[i].trim()
      if (i + 1 < rawParts.length) {
        const part2 = rawParts[i + 1].trim()
        // If part2 looks like a full name "Given Family" (has space + capitalized words),
        // then the comma before it was an author separator, not a Family/Given separator
        const part2Words = part2.split(' ')
        const part2LooksLikeFullName = part2Words.length >= 2 &&
          BibtexParser.isCapitalized(part2Words[0]) &&
          BibtexParser.isCapitalized(part2Words[part2Words.length - 1]) &&
          part2Words[part2Words.length - 1].length > 1

        if (part2LooksLikeFullName) {
          allPairsValid = false
          break
        }
        paired.push(part1 + ', ' + part2)
        i += 2
      } else {
        allPairsValid = false
        break
      }
    }

    if (allPairsValid && paired.length > 1) {
      return paired
    }

    // Try comma-as-author-separator interpretation
    // Each segment after comma split is a separate "Given Family" name
    const segments = []
    for (let j = 0; j < rawParts.length; j++) {
      const seg = rawParts[j].trim()
      if (seg.length > 0) {
        segments.push(seg)
      }
    }

    // Validate: do most segments look like full names?
    if (segments.length >= 2) {
      let fullNameCount = 0
      for (let j = 0; j < segments.length; j++) {
        if (segments[j].indexOf(' ') >= 0) {
          fullNameCount++
        }
      }
      if (fullNameCount >= segments.length / 2) {
        return segments
      }
    }

    // Default: single author
    return [authorStr]
  }

  static isCapitalized(word) {
    if (word.length === 0) return false
    const c = word.charCodeAt(0)
    return c >= 65 && c <= 90
  }

  static normalizeAuthorName(name) {
    const trimmed = name.trim()
    const commaIdx = trimmed.indexOf(',')
    if (commaIdx >= 0) {
      const family = trimmed.substring(0, commaIdx).trim()
      const given = trimmed.substring(commaIdx + 1).trim()
      return given.length > 0 ? given + ' ' + family : family
    }
    const spaceParts = []
    let part = ''
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed.charAt(i) === ' ') {
        if (part.length > 0) {
          spaceParts.push(part)
          part = ''
        }
      } else {
        part += trimmed.charAt(i)
      }
    }
    if (part.length > 0) {
      spaceParts.push(part)
    }
    if (spaceParts.length <= 1) {
      return trimmed
    }
    const family = spaceParts[spaceParts.length - 1]
    let given = ''
    for (let i = 0; i < spaceParts.length - 1; i++) {
      if (given.length > 0) {
        given += ' '
      }
      given += spaceParts[i]
    }
    return given + ' ' + family
  }
}

module.exports = BibtexParser
