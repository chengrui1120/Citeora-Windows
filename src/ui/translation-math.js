// The renderer and the translation service must agree on the exact source
// spans. Keep delimiters and whitespace in raw for lossless plain-text copy.
(function (global) {
  'use strict'

  function split(text) {
    const parts = []
    const delimiters = /\\[\\$()[\]]|\$|[\r\n]/g
    const price = /\$[ \t]?\d+(?:[.,]\d+)*(?=\s+(?:\p{L}{2,}|a\s+\p{L}|\$\w)|[\p{Script=Han}，；。]|[,;:!?](?!\d)|\.(?:\s|$)|\s*[-–—~]\s*\$)/uy
    const closing = { '$': '$', '$$': '$$', '\\(': '\\)', '\\[': '\\]' }
    let from = 0, start = 0, end = '', match
    while ((match = delimiters.exec(text))) {
      let token = match[0]
      if (end === '$' && /[\r\n]/.test(token)) end = ''
      // Two adjacent inline expressions can share a "$$" boundary.
      if (token === '$' && end !== '$' && text[delimiters.lastIndex] === '$') {
        token = '$$'
        delimiters.lastIndex++
      }
      if (end) {
        if (token !== end) continue
        const body = text.slice(start + end.length, match.index)
        const tex = body.trim()
        if (tex) {
          if (start > from) parts.push(text.slice(from, start))
          from = delimiters.lastIndex
          parts.push({ raw: text.slice(start, from), tex, display: end === '$$' || end === '\\]' })
        }
        end = ''
      } else if (closing[token]) {
        // "$5 and $10", "$12–$16" and "花了 $5，得到 $x$" are not pairs.
        if (token === '$') {
          price.lastIndex = match.index
          if (price.test(text)) continue
        }
        start = match.index
        end = closing[token]
      }
    }
    if (from < text.length) parts.push(text.slice(from))
    return parts
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { split }
  else global.CiteoraTranslationMath = { split }
})(globalThis)
