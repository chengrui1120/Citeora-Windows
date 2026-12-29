'use strict'
const fs=require('node:fs')
const path=require('node:path')
const asar=require('@electron/asar')
const assert=require('node:assert/strict')
const archive=path.resolve(process.argv[2])
const files=fs.readdirSync('src',{recursive:true,withFileTypes:true})
  .filter(x=>x.isFile()).map(x=>path.join(x.parentPath,x.name))
files.push('README.md')
const katex=path.join('node_modules','katex','dist')
files.push(path.join(katex,'katex.min.js'),path.join(katex,'katex.min.css'))
for(const file of fs.readdirSync(path.join(katex,'fonts'))){
  if(file.endsWith('.woff2'))files.push(path.join(katex,'fonts',file))
}
assert(fs.readFileSync('build/icon.ico').equals(fs.readFileSync(path.join(path.dirname(archive),'tray.ico'))),'Tray icon mismatch')
for(const name of ['Citeora.WebView.exe','Microsoft.Web.WebView2.Core.dll','WebView2Loader.dll','LICENSE.txt','NOTICE.txt']){
  const source=path.join('.scratch','webview-bin',name)
  const bundled=path.join(path.dirname(archive),'webview',name)
  assert(fs.readFileSync(source).equals(fs.readFileSync(bundled)),'Unexpected WebView2 file: '+name)
}
for(const [source,target] of [['LICENSE','LICENSE-Citeora.txt'],['THIRD-PARTY-NOTICES.txt','THIRD-PARTY-NOTICES.txt']]){
  const bundled=path.join(path.dirname(archive),target)
  assert(fs.readFileSync(source).equals(fs.readFileSync(bundled)),'Unexpected bundled document: '+target)
}
for(const name of files){
  const local=fs.readFileSync(name)
  assert(asar.extractFile(archive,path.normalize(name)).equals(local),'Packaged file out of date: '+name)
}
assert.equal(JSON.parse(asar.extractFile(archive,'package.json')).version,require('../package.json').version)
console.log('Matched '+files.length+' source and resource files to disk.')
