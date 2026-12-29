const fs=require('node:fs')
const path=require('node:path')
const lines=[
  'Citeora for Windows · Third-party notices',
  'The Citeora source, artwork, reader and bibliography adaptations are based on Citeora for HarmonyOS (AGPL v3).',
  'Electron and Chromium licenses accompany the application. PDF.js and its fonts are bundled in src/ui/pdfjs.',
  fs.readFileSync('node_modules/electron/LICENSE','utf8')
]
for(const name of ['LICENSE','standard_fonts/LICENSE_FOXIT','standard_fonts/LICENSE_LIBERATION','cmaps/LICENSE']) {
  const file='src/ui/pdfjs/'+name
  if(fs.existsSync(file)) lines.push('PDF.js · '+name,fs.readFileSync(file,'utf8'))
}
const mathFonts=fs.readdirSync('node_modules/katex/dist/fonts').filter(file=>file.endsWith('.woff2'))
lines.push('KaTeX '+require('katex/package.json').version+' translation fonts · SIL Open Font License 1.1 (below)',
  'Copyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)\n'+
  'Copyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>),\n'+
  'with Reserved Font Names '+[...new Set(mathFonts.map(file=>file.split('-')[0]))].join(', ')+'.',
  'KaTeX math recognition fonts',fs.readFileSync('src/ui/pdfjs/math_fonts/LICENSE','utf8'))
for(const [dir,pkg] of Object.entries(require('../package-lock.json').packages)){
  if(!dir || pkg.dev || !fs.existsSync(dir))continue
  const name=dir.split('node_modules/').at(-1)
  lines.push(name+' '+pkg.version+' · '+pkg.license)
  for(const file of fs.readdirSync(dir).filter(f=>/^(?:license|notice|copying)(?:\.|$)/i.test(f))) {
    if(fs.statSync(path.join(dir,file)).isFile())lines.push(fs.readFileSync(path.join(dir,file),'utf8'))
  }
}
fs.writeFileSync('THIRD-PARTY-NOTICES.txt',lines.join('\r\n\r\n'))
