import {$,esc,call,btn,icon,notify,modal,input,select,textarea,tree,statusNames,itemTypes,report,detailsBox} from './common.js'

export const styles={bibtex:'BibTeX',gbt7714:'GB/T 7714',apa:'APA',mla:'MLA',chicago:'Chicago',ieee:'IEEE',ris:'RIS',csljson:'CSL JSON',endnote:'EndNote XML',harvard:'Harvard',vancouver:'Vancouver',acs:'ACS',nature:'Nature',aip:'AIP',ama:'AMA','chicago-notes':'Chicago Notes','gbt-author-date':'GB/T 7714 著者年份',refer:'Refer',refworks:'RefWorks',mods:'MODS',coins:'COinS',text:'纯文本'}
export function editor(item,folders,save,{importing=false}={}) {
  const types={...itemTypes}
  if(item.itemType && !Object.hasOwn(types,item.itemType))types[item.itemType]=item.itemType
  const choices=tree(folders).map(c=>`<label class="check"><input type="checkbox" name="category" value="${c.id}" ${item.collectionIds?.includes(c.id)?'checked':''}>${esc('　'.repeat(c.depth)+c.name)}</label>`).join('')
  const fields=[
    input('title','标题 *',item.title,'required maxlength="4096" autofocus',true),
    input('author','作者',item.author,'placeholder="多位作者用分号分隔"',true),
    select('itemType','文献类型',types,item.itemType||'journalArticle'),
    input('year','出版年份',item.year||'','type="number" min="1" max="9999"'),
    input('publication','期刊 / 出版物',item.publication),input('doi','DOI',item.doi),
    input('link','原文链接',item.link,'placeholder="https://"',true),
    input('tags','标签',(item.tags||[]).join('，'),'placeholder="用逗号分隔"'),
    select('readStatus','阅读状态',statusNames,item.readStatus||0),
    choices?`<div class="full"><p class="hint">所属分类</p><div class="checks">${choices}</div></div>`:'',
    textarea('summary','摘要',item.summary,4),
    input('keywords','关键词',item.keywords),input('bibKey','BibTeX 引用键',item.bibKey),
    input('volume','卷',item.volume),input('issue','期',item.issue),input('pages','页码',item.pages),input('publisher','出版社',item.publisher),
    input('conference','会议',item.conference),input('place','出版地',item.place),input('edition','版本',item.edition),input('accessDate','访问日期',item.accessDate),
    textarea('notes','文献笔记',item.notes)
  ]
  const download=item.pdfUrl?`<label class="check"><input name="download" type="checkbox" checked>导入时尝试下载公开的 PDF</label>`:''
  modal(importing?'确认导入信息':item.id?'编辑文献':'手动添加文献',`<div class="grid">${fields.join('')}</div>`,importing?'导入文库':'保存',async f=>{
    const value=Object.fromEntries(f)
    value.title=value.title.trim()
    if(!value.title) throw Error('请填写文献标题')
    value.collectionIds=f.getAll('category').map(Number)
    value.tags=value.tags.split(/[,，;；\n]/).map(n=>n.trim()).filter(Boolean)
    value.year=Number(value.year)
    value.readStatus=Number(value.readStatus)
    if(value.bibKey&&!/^[A-Za-z0-9_:.+\/-]{1,128}$/.test(value.bibKey))throw Error('引用键最多 128 个字符，只能使用英文字母、数字和 _ : . + / -')
    if(value.link&&!/^https?:\/\//i.test(value.link))throw Error('原文链接应以 http:// 或 https:// 开头')
    if(item.pdfUrl)value.pdfUrl=item.pdfUrl
    await save(value,!!f.get('download'))
  },{wide:true,extra:download})
}

export function smart(initial,preview,manual) {
  const form=modal('智能导入',input('lookup','DOI、论文标题、arXiv 编号或网址',initial,'required autofocus placeholder="例如 10.1038/nature14539"')+
   '<p class="hint">点击“查找文献”后，会将输入的内容发给 Crossref 或原文网站。导入前请核对作者、出处和附件。</p>',
   '查找文献',async (f,form)=>{
     const value=f.get('lookup').trim()
     if(!value)throw Error('请输入 DOI、论文标题、arXiv 编号或网址')
     const record=await call('lookup',value)
     if(form.isConnected && $('modal').open) preview(record)
     return false
   },{extra:'<button class="link" type="button" id="manual">手动录入</button>'})
  form.querySelector('#manual').onclick=manual
}

export function folderEditor(list,folder,update) {
  const blocked=new Set([folder.id,...(folder.id?tree(list,folder.id).map(c=>c.id):[])])
  const parents=Object.fromEntries([[0,'我的文献'],...tree(list).filter(c=>!blocked.has(c.id)).map(c=>[c.id,'　'.repeat(c.depth)+c.name])])
  modal(folder.id?'编辑分类':'新建分类',input('name','分类名称',folder.name,'required maxlength="128" autofocus')+select('parent','上级分类',parents,folder.parentId||0),'保存',async f=>{
    const id=await call('folder',{id:folder.id||0,name:f.get('name'),parentId:+f.get('parent')})
    await update(id)
  })
}
export function feedEditor(feed,update) {
  modal(feed.id?'编辑订阅源':'添加 RSS 订阅',
    input('url','RSS / Atom 地址',feed.url,'type="url" required placeholder="https://"')+
    input('title','名称（选填）',feed.title,'placeholder="自动获取频道名称"')+
    '<p class="hint">本机保留最近 500 篇文章。可在“文献与存储”中统一设置订阅刷新间隔。</p>',
    feed.id?'保存':'订阅',async f=>{
      const id=await call('feed',{id:feed.id,url:f.get('url').trim(),title:f.get('title').trim()})
      await update(id)
    })
}
export async function citation(ids) {
  const preferred=(await call('preferences')).citeStyle||localStorage.getItem('style')||'bibtex'
  const form=modal('导出引用 · '+ids.length+' 篇',select('style','格式',styles,preferred)+'<textarea rows="11" class="selectable" readonly aria-label="引用预览"></textarea>',
    '复制引用',async ()=>{
      await call('copy',text.value)
      notify('引用已复制')
    },{wide:true,extra:'<button class="outline" type="button" id="saveFile">保存文件</button>'})
  const type=form.elements.style, text=form.querySelector('textarea')
  const refresh=async ()=>{
    const value=type.value
    const result=await call('format',ids,value)
    if(type.value===value) {
      text.value=result
      localStorage.setItem('style',value)
    }
  }
  type.onchange=()=>refresh().catch(report)
  $('saveFile').onclick=async ()=>{
    if(await call('exportText',text.value,type.value)){
      $('modal').close()
      notify('引用文件已保存')
    }
  }
  await refresh()
}
