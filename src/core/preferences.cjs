'use strict'
// Only these non-sensitive settings can be exported or reconciled across PCs.
// No server addresses, account IDs, service selection or authorization flags.
const lists={
  theme:['system','light','dark'],accent:['blue','teal','purple','orange','rose','slate'],
  language:['zh','en','system'],readerTheme:['last','original','paper','mint','night'],
  readerZoom:['last','page','width'],readerLayout:['last','continuous','spread'],
  sidebarOrder:['library,folders,tags,feeds,sites','library,tags,folders,feeds,sites','library,feeds,sites,folders,tags','folders,library,tags,sites,feeds','library,sites,feeds,folders,tags'],
  citeStyle:['bibtex','apa','mla','chicago','ieee','gbt7714','ris','csljson','endnote','harvard','vancouver','acs','nature','aip','ama','chicago-notes','gbt-author-date','refer','refworks','mods','coins','text'],
  bibPattern:['auto','authorYear','authorYearTitle','yearAuthor','keyTitle'],
  density:['comfortable','compact'],trSource:['auto','zh-CN','zh-TW','en','ja','ko','de','fr','es','it','ru','pt','nl'],
  trTarget:['zh-CN','zh-TW','en','ja','ko','de','fr','es','it','ru','pt','nl']
}
function validPreference(k,v){
  if(k==='websites')return Array.isArray(v)&&v.length<=1000&&v.every(site=>{
    if(!site||typeof site.name!=='string'||site.name.length>200||typeof site.url!=='string'||site.url.length>5000)return false
    try{const u=new URL(site.url);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password}catch{return false}
  })
  return Object.hasOwn(lists,k)&&lists[k].includes(v)
}
function preferences(lib){
  return Object.fromEntries(lib.db.prepare('SELECT * FROM preferences').all().map(x=>[x.name,JSON.parse(x.data)]))
}
function savePrefs(lib,patch){
  for(const [name,value] of Object.entries(patch)){
    if(!validPreference(name,value))throw Error('此偏好设置不受支持')
    lib.db.prepare('INSERT OR REPLACE INTO preferences(name,data) VALUES (?,?)').run(name,JSON.stringify(value))
  }
}
module.exports={preferences,savePrefs,validPreference}
