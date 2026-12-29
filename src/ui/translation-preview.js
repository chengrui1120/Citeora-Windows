// Keep the plain string as the editable/copyable value. Neither PDF data nor
// service output is HTML. Only KaTeX builds nodes for delimited expressions.
export function hasMath(text) {
  return window.CiteoraTranslationMath.split(text).some(part => typeof part !== 'string')
}

function copySelection(event) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || !event.clipboardData) return
  const range = selection.getRangeAt(0).cloneRange()
  const box = event.currentTarget
  if (!box.contains(range.commonAncestorContainer)) return
  // A partial selection of a typeset symbol still represents one expression.
  // Avoid copying both the visible HTML and the accessibility MathML.
  for (const el of box.querySelectorAll('[data-latex]')) {
    if (el.contains(range.startContainer)) range.setStartBefore(el)
    if (el.contains(range.endContainer)) range.setEndAfter(el)
  }
  const fragment = range.cloneContents()
  for (const el of fragment.querySelectorAll('[data-latex]')) el.replaceWith(el.dataset.latex)
  event.clipboardData.setData('text/plain', fragment.textContent)
  event.preventDefault()
}

export function renderTranslation(box, text) {
  const content = document.createDocumentFragment()
  let count = 0, budget = 20000
  for (const part of window.CiteoraTranslationMath.split(text)) {
    if (typeof part === 'string') {
      content.append(part)
      continue
    }
    const {raw, tex, display} = part
    // A malformed or unusually large formula must never hide the paragraph.
    if (tex.length <= 2048 && ++count <= 256 && (budget -= tex.length) >= 0) {
      const el = document.createElement('span')
      el.className = display ? 'trMath trDisplay' : 'trMath'
      el.dir = 'ltr'
      el.dataset.latex = raw
      try {
        window.katex.render(tex, el, {
          displayMode: display, throwOnError: true, trust: false,
          maxExpand: 250, maxSize: 12, strict: 'error'
        })
        content.append(el)
        continue
      } catch { /* Keep the original LaTeX available for review and editing. */ }
    }
    content.append(raw)
  }
  box.replaceChildren(content)
  box.scrollTop = 0
  box.scrollLeft = 0
  box.oncopy = copySelection
}
