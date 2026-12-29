'use strict'
function fixture(code){
  const contents='BT /F1 20 Tf 48 760 Td (Citeora Windows - Cloud Test '+code+') Tj ET'
  const items=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length '+contents.length+' >>\nstream\n'+contents+'\nendstream']
  let doc='%PDF-1.4\n'
  const xrefs=[]
  for(const s of items){
    xrefs.push(doc.length)
    doc+=xrefs.length+' 0 obj\n'+s+'\nendobj\n'
  }
  const pos=doc.length
  doc+='xref\n0 6\n0000000000 65535 f \n'+xrefs.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')
  return Buffer.from(doc+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n')
}
module.exports={fixture}
