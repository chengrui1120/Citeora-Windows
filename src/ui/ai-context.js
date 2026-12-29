import {loadPdfBytes} from './pdf-bytes.js'

const LIMIT = 60000
const english = () => document.documentElement.lang === 'en'
const size = text => Array.from(text).length
function cut(text, limit) {
  const chars = Array.from(text.slice(0, limit * 2))
  return chars.length <= limit ? chars.join('') : chars.slice(0, Math.max(0, limit - 1)).join('') + '…'
}

// Extract text locally using the same non-executable PDF.js configuration as metadata lookup.
// Previewing avoids changing reading progress and read status.
async function extract(item, budget, active, progress) {
  let task
  try {
    await import('./pdfjs/pdf.min.js')
    const pdf = window.pdfjsLib
    const resources = new URL('./pdfjs/', import.meta.url).href
    pdf.GlobalWorkerOptions.workerSrc = resources + 'pdf.worker.min.js'
    const data = await loadPdfBytes(item.id,false,active)
    if (!active()) return null
    task = pdf.getDocument({
      data, isEvalSupported: false, disableFontFace: true, cMapPacked: true,
      cMapUrl: resources + 'cmaps/', standardFontDataUrl: resources + 'standard_fonts/'
    })
    const doc = await task.promise
    let left = budget, text = '', skipped = 0, truncated = false
    for (let i = 1; i <= doc.numPages; i++) {
      if (!active()) return null
      progress(i, doc.numPages)
      const page = await doc.getPage(i)
      try {
        const content = await page.getTextContent()
        const pageText = content.items.map(t => (t.str || '') + (t.hasEOL ? '\n' : ' '))
          .join('').replace(/[ \t]+/g, ' ').replace(/ +\n/g, '\n').trim()
        if (!pageText) { skipped++; continue }
        const block = (english() ? '\n\n[PDF page ' + i + ']\n' : '\n\n[PDF 第 ' + i + ' 页]\n') + pageText
        if (block.length > left && size(block) > left) {
          text += cut(block, left)
          truncated = true
          break
        }
        text += block
        left -= size(block)
        if (left < 24 && i < doc.numPages) { truncated = true; break }
      } finally { page.cleanup() }
    }
    return { text, skipped, truncated }
  } catch {
    // The dialog marks any fallback explicitly before the user can send.
    return null
  } finally {
    await task?.destroy().catch(() => {})
  }
}

export async function aiContext(items, mode, active, progress) {
  const budget = Math.floor((LIMIT + 2) / items.length) - 2
  if (budget < 120) throw Error(english() ? 'Select fewer papers per question to include more of each paper.' : '所选文献过多，请分批提问，让每篇文献都能保留更多内容。')
  const documents = []
  let abbreviated = 0, metadata = 0, fallback = 0, pdfCount = 0, skipped = 0
  for (let i = 0; i < items.length; i++) {
    if (!active()) return null
    const item = items[i]
    const lines = [(english() ? '[Source ' : '[文献 ') + (i + 1) + '] ' + item.title, item.author,
      [item.publication, item.year || ''].filter(Boolean).join(' · '),
      item.doi && 'DOI ' + item.doi].filter(Boolean)
    const header = lines.join('\n')
    const headerBudget = Math.min(2500, Math.floor(budget * 0.4))
    let shortened = header.length > headerBudget && size(header) > headerBudget
    let block = cut(header, headerBudget)
    const room = budget - size(block)
    let pdf
    if (mode === 'full' && item.hasPrimaryAttachment) {
      pdf = await extract(item, room, active, (page, pages) =>
        progress(english() ? 'Extracting paper ' + (i + 1) + ' locally · Page ' + page + ' / ' + pages :
          '正在本机提取第 ' + (i + 1) + ' 篇 · 第 ' + page + ' / ' + pages + ' 页'))
    }
    if (pdf?.text) {
      block += pdf.text
      shortened ||= pdf.truncated
      skipped += pdf.skipped
      pdfCount++
    } else {
      if (mode === 'full') fallback++
      const summary = String(item.summary || '').trim()
      if (!summary) metadata++
      const material = summary ? (english() ? '\n\n[Abstract]\n' : '\n\n[摘要]\n') + summary :
        (english() ? '\n[Metadata only. No abstract or full text.]' : '\n[仅书目信息，未提供摘要或正文]')
      shortened ||= material.length > room && size(material) > room
      block += cut(material, room)
    }
    if (shortened) abbreviated++
    documents.push(block)
  }
  const notes = []
  if (pdfCount) notes.push(pdfCount + (english() ? ' with PDF text' : ' 篇使用 PDF 正文'))
  if (fallback) notes.push(fallback + (english() ? ' without PDF text, using abstracts or citation details' : ' 篇未能读取 PDF 正文，改用摘要或书目信息'))
  if (metadata) notes.push(metadata + (english() ? ' with citation details only' : ' 篇只有书目信息'))
  if (abbreviated) notes.push(abbreviated + (english() ? ' shortened to fit the character limit' : ' 篇超过字数限制，仅使用部分内容'))
  if (skipped) notes.push(skipped + (english() ? ' pages without readable text' : ' 页未能读取文字'))
  const text = documents.join('\n\n')
  return { text, count: size(text), note: notes.join(' · '), warning: !!(fallback || metadata || abbreviated || skipped) }
}
