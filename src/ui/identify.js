import {loadPdfBytes} from './pdf-bytes.js'

// Look for a DOI on the first page locally. Only the user's confirmed query
// will later be sent to the metadata provider.
export async function lookupHint(item) {
  if(item.doi || !item.hasPrimaryAttachment)return item.doi||item.title
  let task
  try{
    await import('./pdfjs/pdf.min.js')
    const pdf=window.pdfjsLib
    pdf.GlobalWorkerOptions.workerSrc=new URL('./pdfjs/pdf.worker.min.js',import.meta.url).href
    const resources=new URL('./pdfjs/',import.meta.url).href
    task=pdf.getDocument({
      data:await loadPdfBytes(item.id),isEvalSupported:false,disableFontFace:true,
      cMapUrl:resources+'cmaps/',cMapPacked:true,standardFontDataUrl:resources+'standard_fonts/'
    })
    const doc=await task.promise
    const metadata=await doc.getMetadata()
    const page=await doc.getPage(1)
    const text=await page.getTextContent()
    const sources=[metadata.info?.Subject,metadata.info?.Keywords,metadata.info?.Title,text.items.map(i=>i.str).join(' ')]
    for(const source of sources) {
      const found=source?.match(/10\.\d{4,9}\/[-._;()/:a-zA-Z0-9]+/i)
      if(found)return found[0].replace(/[.,;]+$/,'')
    }
    const title=metadata.info?.Title?.trim()
    if(title&&title.length>8&&!/^(untitled|word|microsoft|\w+\.pdf)/i.test(title))return title
  }catch{ /* The filename is still useful for scanned or locked documents. */ }
  finally{await task?.destroy().catch(()=>{})}
  return item.title
}
