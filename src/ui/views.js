import {esc,icon,btn,options,date,itemTypes,statusNames} from './common.js'

const art=`<svg class="art" viewBox="0 0 210 148" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs><linearGradient id="folder" x1=".1" x2=".7" y1="0" y2="1"><stop stop-color="#79afff"/><stop offset="1" stop-color="#185be9"/></linearGradient>
    <linearGradient id="page" x2="0.6" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#e0edff"/></linearGradient></defs>
  <ellipse cx="106" cy="130" rx="78" ry="7" fill="#377af8" opacity=".1"/>
  <circle cx="105" cy="78" r="66" fill="#4186fa" opacity=".07"/>
  <path d="M38 46a7 7 0 0 1 7-7h38l10 11h66a8 8 0 0 1 8 8v62a8 8 0 0 1-8 8H50a8 8 0 0 1-8-8Z" fill="#1959d2"/>
  <g transform="rotate(-11 100 65)"><rect x="60" y="17" width="70" height="89" rx="6" fill="#bdd8ff" stroke="#86b3f7"/><path d="M70 30h40M70 37h27" stroke="#749de0" stroke-width="3" stroke-linecap="round"/></g>
  <g transform="rotate(8 119 68)"><rect x="84" y="16" width="69" height="87" rx="6" fill="url(#page)" stroke="#9fbef5"/>
    <path d="M96 31h32" stroke="#3479f8" stroke-width="4" stroke-linecap="round"/><path d="M96 43h43M96 50h43M96 57h26" stroke="#b7cff4" stroke-width="3.5" stroke-linecap="round"/></g>
  <path d="M44 75q0-7 8-7h44l10-9h60q9 0 8 9l-8 52q-1 9-10 9H52q-9 0-9-9Z" fill="url(#folder)" stroke="#4b8dfb"/>
  <path d="M96 95h23m-11.5-11.5v23" stroke="white" stroke-width="4" stroke-linecap="round"/>
  <path d="m169 25 2 6 6 2-6 2-2 6-2-6-6-2 6-2zM29 73l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z" fill="#72a8fc"/>
  <circle cx="186" cy="82" r="3" stroke="#8ab6fa" stroke-width="2"/><circle cx="43" cy="26" r="3" fill="#a2c8ff"/>
</svg>`

export const startGuide=`<h3>快速开始</h3><div class="guide">${[
 ['smart','scan-search','智能导入','输入 DOI、论文标题或网页地址，查找并核对文献信息。'],
 ['refs','files','迁移已有文献','从 BibTeX、RIS、EndNote XML、CSL JSON 或 Zotero RDF 导入。'],
 ['backup-import','archive-restore','恢复 Citeora 备份','从 .citeora 备份导入文献、PDF 和笔记。']
].map(([action,symbol,title,desc])=>`<button data-do="${action}"><span class="symbol">${icon(symbol)}</span><span><b>${title}</b><span class="hint">${desc}</span></span></button>`).join('')}</div>
<section><h3>常用快捷键</h3><div class="keys">${[['搜索文献','Ctrl K'],['导入文件','Ctrl O'],['手动添加','Ctrl N'],['导出引用','Ctrl E']].map(([a,b])=>`<div class="between"><span>${a}</span><kbd>${b}</kbd></div>`).join('')}</div></section>`

export const emptyLibrary=`<div class="empty">${art}<h2>添加第一篇文献</h2>
<p>将 PDF 或文献文件拖到这里<br>也可以通过 DOI 或网址导入</p>
<div class="actions">${btn('import','folder-open','导入文件','primary','','选择文件')}${btn('smart','scan-search','智能导入','outline','','智能导入')}</div>
${btn('manual','pen-line','手动添加','link','','手动录入文献')}</div>`

export function emptyList(title,description='',symbol='inbox',action=''){
  return `<div class="empty">${icon(symbol,'large')}<h2>${esc(title)}</h2><p>${esc(description)}</p>${action}</div>`
}

export function navRow(key,label,symbol,count,active,extra='',prefix='',depth=0) {
  return `<div data-nav="${esc(key)}" class="navitem ${active===key?'active':''}" title="${esc(label)}" style="padding-left:${12+depth*16}px" ${key.startsWith('c:')?'draggable="true"':''}>
  ${prefix}${icon(symbol)}<span class="truncate">${esc(label)}</span>${extra}<small class="count">${count??''}</small></div>`
}

export function table(items,selected,checked,sort,asc,limit){
  const by=(key,label)=>`<button data-do="sort" data-arg="${key}">${label}${sort===key?icon(asc?'arrow-up':'arrow-down'):''}</button>`
  return `<div class="table"><div class="head"><input type="checkbox" title="全选" id="all" ${checked.size===items.length?'checked':''}><span></span>${by('title','文献标题')}${by('author','作者')}${by('year','年份')}${icon('paperclip')}</div>
    ${items.slice(0,limit).map(it=>`<div class="row ${checked.has(it.id)||it.id===selected?'selected':''}" data-id="${it.id}" draggable="true">
    <input type="checkbox" data-check="${it.id}" aria-label="选择文献" ${checked.has(it.id)?'checked':''}>
    ${btn('star','star',it.isStarred?'取消星标':'添加星标','icon '+(it.isStarred?'starred':''),it.id)}
    <div class="grow"><div class="name" title="${esc(it.title)}">${esc(it.title)}</div><div class="tagline"><span class="dot read${it.readStatus}" title="${statusNames[it.readStatus]}"></span><span class="truncate">${esc(it.publication||it.conference||itemTypes[it.itemType]||it.itemType)}${it.tags.length?'  ·  '+esc(it.tags.join(' / ')):''}</span></div></div>
    <span class="truncate normal" title="${esc(it.author)}">${esc(it.author||'—')}</span><span class="normal">${it.year||'—'}</span>
    ${it.hasPrimaryAttachment?btn('pdf','file-text','阅读 PDF','icon pdf',it.id):'<span></span>'}</div>`).join('')}
    ${items.length>limit?btn('more','','继续加载','link','','加载更多文献'):''}</div>`
}

const readingSummary=pdf=>(pdf.page?'第 '+Number(pdf.page)+' 页 · ':'')+(Number(pdf.markCount)||0)+' 条标注'
function extraPdfView(pdf) {
  const name=esc(pdf.pdfName||pdf.title)
  return `<div class="mutedline">
    <button type="button" data-do="pdf" data-arg="${pdf.id}" class="link grow" title="${name}" translate="no">
      ${icon('file-text')}<span class="truncate grow" style="text-align:left">${name}</span>
    </button>
    ${btn('export-pdf','download','另存原始 PDF','link',pdf.id,'另存 PDF')}
  </div>${pdf.page||pdf.markCount?`<div class="hint" style="margin:0 0 6px 30px">${readingSummary(pdf)}</div>`:''}`
}
export function itemView(it,folders) {
  const trash=!!it.deletedAt
  const detailLink=(href,label=href)=>btn('open','',href,'link',href,label)
  const fields=[['作者',it.author],['年份',it.year||''],['期刊',it.publication],['会议',it.conference],['卷 / 期',[it.volume,it.issue].filter(Boolean).join(' / ')],['页码',it.pages],['出版社',it.publisher],['出版地',it.place],['版本',it.edition],['访问日期',it.accessDate],['DOI',it.doi],['原文',it.link],['引用键',it.bibKey],['关键词',it.keywords],['添加于',date(it.dateAdded)]]
  const tags=it.tags.map(t=>btn('tag-view','',t,'pill',t,t)).join('')
  const collections=folders.filter(c=>it.collectionIds.includes(c.id)).map(c=>btn('category','folder',c.name,'pill gray',c.id,c.name)).join('')
  return `<div class="between">
   <span class="badge">${esc(itemTypes[it.itemType]||it.itemType)}</span>
   ${trash?'<span class="hint">已删除</span>':`<div class="flex"><select id="readStatus" title="阅读状态">${options(statusNames,it.readStatus)}</select>
    ${btn('edit','pen-line','编辑文献')}${btn('item-menu','ellipsis','更多操作')}</div>`}</div>
   <h2>${esc(it.title)}</h2>
   <div class="author">${esc([it.author,it.year||''].filter(Boolean).join('  ·  '))}</div>
   <div class="actions">${trash?btn('restore','undo-2','恢复文献','primary','','恢复文献')+btn('purge','trash-2','永久删除','outline danger','','永久删除'):
    (it.hasPrimaryAttachment?btn('pdf','book-open','打开 PDF','primary',it.id,'阅读 PDF'):btn('attach','paperclip','添加 PDF','primary','','添加 PDF'))+btn('cite','quote','导出引用','outline','','引用')}</div>
   ${it.hasPrimaryAttachment?`<div class="mutedline" style="margin-top:10px"><span class="truncate" title="${esc(it.pdfName)}">${readingSummary(it)}</span><span class="grow"></span>${btn('export-pdf','download','另存原始 PDF','link','','另存 PDF')}</div>`:''}
   ${!trash&&it.extraPdfs?.length?`<section><h3>其他 PDF</h3>${it.extraPdfs.map(extraPdfView).join('')}</section>`:''}
   ${tags||collections?`<div style="margin-top:12px">${collections}${tags}</div>`:''}
   ${trash?'':'<div class="extras">'+btn('translate-item','languages','翻译标题和摘要','outline','','翻译')+btn('assistant','sparkles','AI 助手','outline','','AI 助手')+'</div>'}
   <section><div class="between" style="margin-bottom:8px"><h3 style="margin:0">文献信息</h3>${trash?'':btn('identify','scan-search','用 DOI 或标题补全文献信息','link','','补全信息')}</div><dl>${fields.filter(([,v])=>v).map(([key,val])=>`<dt>${key}</dt><dd>${key==='DOI'?detailLink('https://doi.org/'+val,val):key==='原文'?detailLink(val):esc(val)}</dd>`).join('')}</dl></section>
   ${it.summary?`<section><h3>摘要</h3><p>${esc(it.summary)}</p></section>`:''}
   <section><div class="between"><h3>文献笔记</h3><span class="hint" id="noteState"></span></div>
   <textarea id="note" placeholder="记录想法与要点…" ${trash?'readonly':''}>${esc(it.notes)}</textarea></section>`
}
export function feedView(a) {
  return `<div class="hint">${esc(date(a.date))}</div><h2>${esc(a.title)}</h2><div class="author">${esc(a.author)}</div>
   <div class="actions">${a.link?btn('open','external-link','打开原文','primary',a.link,'阅读原文'):''}${btn('feed-save','plus','添加到文库','outline','','添加到文库')}</div>
   <div class="extras">${btn('translate-feed','languages','翻译文章摘要','outline','','翻译')}</div><section><h3>摘要</h3><p>${esc(a.summary||'此订阅没有提供摘要。')}</p></section>`
}
export function feedTable(items,selected) {
  return items.map(a=>`<div class="row feed ${a.index===selected?'selected':''} ${a.read?'read':''}" data-article="${a.index}">
   <span>${a.read?'':'<span class="dot"></span>'}</span>
   <div class="grow"><div class="name" title="${esc(a.title)}">${esc(a.title)}</div>
   <div class="tagline truncate">${esc(String(a.author||a.summary||a.link||'').slice(0,240))}</div></div><span class="hint">${esc(date(a.date))}</span></div>`).join('')
}
