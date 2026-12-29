'use strict'
// Ported from Citeora 2.5.1, utils/AuthorName.ets (AGPL-3.0).

/**
 * AuthorName — Utility class for parsing flat author strings and formatting
 * them per citation style requirements.
 *
 * The LiteratureItem.author field is a flat string like "John Smith, Jane Doe"
 * or "Smith, John and Smith, Jane". This class parses those into structured
 * family/given names and provides per-style formatting methods.
 */
class AuthorName {
  family = ''    // Last name / Surname
  given = ''     // First name / Given name
  literal = ''   // Organization name or full literal (when can't split)
  isOrganization = false

  /**
   * Parse a flat author string into an array of AuthorName objects.
   * Tries splitting by: " and " → "; " → smart comma splitting
   */
  static parseAuthors(authorString) {
    if (authorString.length === 0) {
      return []
    }

    const trimmed = authorString.trim()
    if (trimmed.length === 0) {
      return []
    }

    // Step 1: Try splitting on " and " (BibTeX convention)
    let segments = AuthorName.splitByAnd(trimmed)

    // Step 2: Expand any semicolon-separated authors within each segment
    const expanded = []
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i].trim()
      if (seg.length === 0) {
        continue
      }
      // Split on "; " (RIS/ACS convention)
      const semiParts = seg.split(/[;；]\s*/)
      for (let j = 0; j < semiParts.length; j++) {
        const sp = semiParts[j].trim()
        if (sp.length > 0) {
          expanded.push(sp)
        }
      }
    }

    // Step 3: If we only got one segment and it contains commas,
    // try smart comma splitting for comma-separated author lists
    // e.g. "Teng Wang, Guoliang Chen, Jingxue Bi, ..."
    if (expanded.length === 1 && expanded[0].indexOf(',') >= 0) {
      const smartSplit = AuthorName.smartCommaSplit(expanded[0])
      if (smartSplit.length > 1) {
        expanded.length = 0
        for (let i = 0; i < smartSplit.length; i++) {
          expanded.push(smartSplit[i])
        }
      }
    }

    // Step 4: Parse each segment into an AuthorName
    const result = []
    for (let i = 0; i < expanded.length; i++) {
      const name = AuthorName.parseSingleName(expanded[i])
      if (name !== null) {
        result.push(name)
      }
    }

    return result
  }

  /**
   * Smart comma splitting for author lists without "and" or ";" separators.
   *
   * When an author string contains commas but no "and" or ";", the commas could be:
   * a) Surname/Given separators: "Smith, John" (one author)
   * b) Author separators: "Teng Wang, Guoliang Chen, Jingxue Bi" (multiple authors)
   *
   * Heuristic: look at what follows each comma. If the text after a comma starts
   * with a pattern that looks like a separate full name (capitalized word(s) followed
   * by another capitalized word or more text), it's likely a new author.
   *
   * Specifically: if the segment after a comma looks like "FirstName LastName" (two+
   * words starting with capitals, no comma in between), we split there.
   *
   * This handles the common case from poorly-formatted BibTeX where authors are
   * listed as "Teng Wang, Guoliang Chen, Jingxue Bi" instead of using "and".
   */
  static smartCommaSplit(authorStr) {
    // Check if this looks like a "Family, Given" pattern (standard BibTeX)
    // If the first comma is followed by a single word or initials, it's likely
    // "Family, Given" not a multi-author list.
    // e.g. "Smith, John" → one author; "Wang, Teng, Chen, Guoliang" → ambiguous

    // Strategy: split on commas, then recombine pairs that look like "Family, Given"
    const rawParts = authorStr.split(',')

    // If only 2 parts, it's likely "Family, Given" — one author
    if (rawParts.length <= 2) {
      return [authorStr]
    }

    // Check if this is a standard "Family1, Given1 and Family2, Given2" pattern
    // by seeing if alternating parts look like family names vs given names.
    // In "Wang, Teng, Chen, Guoliang, Bi, Jingxue":
    //   rawParts = ["Wang", " Teng", " Chen", " Guoliang", " Bi", " Jingxue"]
    //   Odd-indexed parts are given names (shorter), even-indexed are family names

    // Try the "alternating Family, Given" interpretation
    const pairedAuthors = []
    let i = 0
    let allPairsValid = true

    while (i < rawParts.length) {
      const part1 = rawParts[i].trim()
      if (i + 1 < rawParts.length) {
        const part2 = rawParts[i + 1].trim()
        // Check if part1 looks like a family name and part2 like a given name
        // A family name is typically 1-2 words, a given name is typically 1-3 words
        // Most importantly: part2 should NOT start with another full name pattern
        // (a capitalized word followed by more words that also look like a name)

        // If part2 contains a space and the first word is capitalized and the
        // second word is also capitalized, it's likely TWO names not a given name
        // e.g. "Teng Wang" in "Wang, Teng Wang" doesn't make sense as a given name
        const part2Words = part2.split(' ')
        const part2HasFullName = part2Words.length >= 2 &&
          AuthorName.isCapitalized(part2Words[0]) &&
          AuthorName.isCapitalized(part2Words[part2Words.length - 1]) &&
          part2Words[part2Words.length - 1].length > 1

        if (part2HasFullName) {
          // part2 looks like "Given Family" — this is NOT a "Family, Given" pair
          // Instead, the comma is separating different authors
          allPairsValid = false
          break
        }

        // This pair looks like "Family, Given"
        pairedAuthors.push(part1 + ', ' + part2)
        i += 2
      } else {
        // Odd number of parts — doesn't fit Family/Given pairing
        allPairsValid = false
        break
      }
    }

    if (allPairsValid && pairedAuthors.length > 1) {
      return pairedAuthors
    }

    // The alternating "Family, Given" pattern doesn't work.
    // Try the "comma as author separator" interpretation:
    // Each comma-separated segment is a separate "Given Family" name.
    // e.g. "Teng Wang, Guoliang Chen, Jingxue Bi, Jiaqi Dong, ..."
    const segments = []
    for (let j = 0; j < rawParts.length; j++) {
      const seg = rawParts[j].trim()
      if (seg.length > 0) {
        // Check if this segment looks like a standalone name
        // (not a family-name-only remnant from a "Family, Given" split)
        if (seg.indexOf(' ') >= 0 || segments.length === 0) {
          segments.push(seg)
        } else if (segments.length > 0) {
          // Single word — might be a family name that goes with the previous given
          // But if we already have multi-word segments, treat this as a new author
          segments.push(seg)
        }
      }
    }

    // Validate: do most segments look like full names (have spaces)?
    if (segments.length >= 2) {
      let fullNameCount = 0
      for (let j = 0; j < segments.length; j++) {
        if (segments[j].indexOf(' ') >= 0) {
          fullNameCount++
        }
      }
      // If at least half look like full names, use comma-as-separator
      if (fullNameCount >= segments.length / 2) {
        return segments
      }
    }

    // Default: couldn't split, return as-is (single author)
    return [authorStr]
  }

  /**
   * Check if a word starts with a capital letter.
   */
  static isCapitalized(word) {
    if (word.length === 0) {
      return false
    }
    const c = word.charCodeAt(0)
    return c >= 65 && c <= 90 // A-Z
  }

  /**
   * Split author string by " and " separator.
   * Handles both " and " and " And " case-insensitively.
   */
  static splitByAnd(s) {
    // Check if " and " appears — if so, split by it
    const lower = s.toLowerCase()
    if (lower.indexOf(' and ') >= 0) {
      // Split manually to avoid regex
      const parts = []
      let remaining = s
      while (remaining.length > 0) {
        const idx = remaining.toLowerCase().indexOf(' and ')
        if (idx < 0) {
          parts.push(remaining.trim())
          break
        }
        parts.push(remaining.substring(0, idx).trim())
        remaining = remaining.substring(idx + 5) // skip " and "
      }
      return parts
    }
    return [s]
  }

  /**
   * Parse a single name string into an AuthorName.
   * Handles:
   * - "Smith, John" → family=Smith, given=John
   * - "John Smith" → family=Smith, given=John
   * - "张伟" → literal=张伟 (Chinese, stays as-is)
   * - "IEEE" → literal=IEEE, isOrganization=true
   */
  static parseSingleName(nameStr) {
    const name = new AuthorName()
    const trimmed = nameStr.trim()
    if (trimmed.length === 0) {
      return null
    }

    // Check if Chinese name
    if (AuthorName.containsChinese(trimmed)) {
      name.literal = trimmed
      name.family = trimmed
      name.given = ''
      name.isOrganization = false
      return name
    }

    // Check if organization (all uppercase, no spaces, or known patterns)
    if (AuthorName.isOrganizationName(trimmed)) {
      name.literal = trimmed
      name.family = trimmed
      name.given = ''
      name.isOrganization = true
      return name
    }

    // Try "Family, Given" pattern (comma present)
    const commaIdx = trimmed.indexOf(',')
    if (commaIdx >= 0) {
      const familyPart = trimmed.substring(0, commaIdx).trim()
      const givenPart = trimmed.substring(commaIdx + 1).trim()
      if (familyPart.length > 0) {
        name.family = familyPart
        name.given = givenPart
        name.literal = trimmed
        name.isOrganization = false
        return name
      }
    }

    // Try "Given Family" pattern (last word = family)
    const lastSpaceIdx = trimmed.lastIndexOf(' ')
    if (lastSpaceIdx >= 0) {
      const givenPart = trimmed.substring(0, lastSpaceIdx).trim()
      const familyPart = trimmed.substring(lastSpaceIdx + 1).trim()
      // If family part is a suffix like "Jr.", "III", etc., look further back
      const suffixes = ['Jr.', 'Jr', 'Sr.', 'Sr', 'III', 'II', 'IV']
      let isSuffix = false
      for (let i = 0; i < suffixes.length; i++) {
        if (familyPart === suffixes[i]) {
          isSuffix = true
          break
        }
      }
      if (isSuffix && givenPart.length > 0) {
        // Look for another space
        const prevSpace = givenPart.lastIndexOf(' ')
        if (prevSpace >= 0) {
          name.family = givenPart.substring(prevSpace + 1).trim()
          name.given = givenPart.substring(0, prevSpace).trim() + ' ' + familyPart
        } else {
          name.family = givenPart
          name.given = familyPart
        }
      } else {
        name.family = familyPart
        name.given = givenPart
      }
      name.literal = trimmed
      name.isOrganization = false
      return name
    }

    // Single word — treat as family name
    name.family = trimmed
    name.given = ''
    name.literal = trimmed
    name.isOrganization = false
    return name
  }

  /**
   * Check if a string contains CJK characters (Chinese/Japanese/Korean).
   */
  static containsChinese(s) {
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i)
      if (code >= 0x4e00 && code <= 0x9fff) {
        return true
      }
      // CJK Extension A
      if (code >= 0x3400 && code <= 0x4dbf) {
        return true
      }
      // CJK Compatibility Ideographs
      if (code >= 0xf900 && code <= 0xfaff) {
        return true
      }
    }
    return false
  }

  /**
   * Detect if a name is an organization name.
   * Heuristic: all uppercase with no spaces, or known org patterns.
   */
  static isOrganizationName(name) {
    // Single word, all uppercase — likely an organization (IEEE, ACM, WHO, etc.)
    if (name.indexOf(' ') < 0 && name.length <= 10 && name === name.toUpperCase() && name.length >= 2) {
      // Check if it's all letters
      let allLetters = true
      for (let i = 0; i < name.length; i++) {
        const c = name.charCodeAt(i)
        if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) {
          allLetters = false
          break
        }
      }
      if (allLetters) {
        return true
      }
    }
    return false
  }

  /**
   * Check if this name is Chinese.
   */
  isChinese() {
    return AuthorName.containsChinese(this.family) || AuthorName.containsChinese(this.literal)
  }

  /**
   * Get initials from given name.
   * @param given - The given (first) name string
   * @param withPeriods - Whether to add periods after each initial
   * @param withSpaces - Whether to add spaces between initials
   */
  static getInitials(given, withPeriods, withSpaces) {
    if (given.length === 0) {
      return ''
    }
    const parts = given.split(' ')
    const initials = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim()
      if (part.length === 0) {
        continue
      }
      // Handle hyphenated names: "Jean-Pierre" → "J.-P."
      if (part.indexOf('-') >= 0) {
        const hyphenParts = part.split('-')
        const hyphenInitials = []
        for (let j = 0; j < hyphenParts.length; j++) {
          const hp = hyphenParts[j].trim()
          if (hp.length > 0) {
            hyphenInitials.push(hp.charAt(0).toUpperCase())
          }
        }
        if (hyphenInitials.length > 0) {
          const joined = hyphenInitials.join('-')
          initials.push(joined)
        }
      } else {
        initials.push(part.charAt(0).toUpperCase())
      }
    }

    const sep = withSpaces ? ' ' : ''
    const period = withPeriods ? '.' : ''

    // For hyphenated initials, add periods inside: "J-P" → "J.-P."
    const result = []
    for (let i = 0; i < initials.length; i++) {
      const init = initials[i]
      if (init.indexOf('-') >= 0) {
        const hp = init.split('-')
        const fixed = []
        for (let j = 0; j < hp.length; j++) {
          fixed.push(hp[j] + period)
        }
        result.push(fixed.join('-'))
      } else {
        result.push(init + period)
      }
    }
    return result.join(sep)
  }

  // ── Format methods per citation style ──────────────────────

  /**
   * APA format: "Family, G. M." — surname, initials with periods
   */
  formatApa() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, true, true)
    if (initials.length === 0) {
      return this.family
    }
    return this.family + ', ' + initials
  }

  /**
   * APA short (in-text): "Family"
   */
  formatApaShort() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    return this.family
  }

  /**
   * MLA format for first author: "Family, Given"
   */
  formatMla() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    if (this.given.length === 0) {
      return this.family
    }
    return this.family + ', ' + this.given
  }

  /**
   * MLA format for 2nd+ author: "Given Family" (no inversion)
   */
  formatMlaSubsequent() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    if (this.given.length === 0) {
      return this.family
    }
    return this.given + ' ' + this.family
  }

  /**
   * Chicago Bibliography: "Family, Given" for all authors
   */
  formatChicagoBib() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    if (this.given.length === 0) {
      return this.family
    }
    return this.family + ', ' + this.given
  }

  /**
   * Chicago Author-Date: "Family, Given"
   */
  formatChicagoAd() {
    return this.formatChicagoBib()
  }

  /**
   * Harvard format: "Family, G.M." — surname, initials (periods, no spaces)
   */
  formatHarvard() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, true, false)
    if (initials.length === 0) {
      return this.family
    }
    return this.family + ', ' + initials
  }

  /**
   * Vancouver/ICMJE format: "Family GM" — no periods, no spaces between initials
   */
  formatVancouver() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, false, false)
    if (initials.length === 0) {
      return this.family
    }
    return this.family + ' ' + initials
  }

  /**
   * IEEE format: "G. M. Family" — initials before surname, with periods
   */
  formatIeee() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, true, true)
    if (initials.length === 0) {
      return this.family
    }
    return initials + ' ' + this.family
  }

  /**
   * ACS format: "Family, G. M." — surname, initials with periods
   */
  formatAcs() {
    if (this.isOrganization) {
      return this.literal
    }
    if (this.isChinese()) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, true, true)
    if (initials.length === 0) {
      return this.family
    }
    return this.family + ', ' + initials
  }

  /**
   * GB/T 7714 Chinese name handling: keep Chinese name as-is.
   * Western: "FAMILY G" (surname uppercase, given as initial)
   */
  formatGbtChinese() {
    if (this.isChinese()) {
      return this.literal
    }
    if (this.isOrganization) {
      return this.literal
    }
    const initials = AuthorName.getInitials(this.given, false, false)
    if (initials.length === 0) {
      return this.family.toUpperCase()
    }
    return this.family.toUpperCase() + ' ' + initials
  }

  /**
   * BibTeX format: "Family, Given" — BibTeX convention
   */
  formatBibtex() {
    if (this.isOrganization) {
      return '{' + this.literal + '}'
    }
    if (this.isChinese()) {
      return this.literal
    }
    if (this.given.length === 0) {
      return this.family
    }
    return this.family + ', ' + this.given
  }
}

module.exports = AuthorName
