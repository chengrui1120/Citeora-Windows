import {$,call,icon,modal,errorText,notify} from './common.js'

const body=`<div class="cloudPanel">
  <div class="cloudState flex">
    ${icon('folder-down')}
    <div class="grow">
      <h3>只在本机保存副本</h3>
      <div class="hint">Citeora 不会更改或删除原文件，也不会把本机的修改传回原文件夹。</div>
    </div>
  </div>
  <div class="information cloudPreview">
    <h3>选择包含所有分类的文库文件夹</h3>
    <p>如果使用云盘，请先把整个文库下载到这台电脑。扫描后可以预览要导入的文献。</p>
    <p>可以导入文献信息、分类、标签、文献笔记和主 PDF。文件夹不包含阅读进度、PDF 批注和应用设置。</p>
    <p>更改鸿蒙版的存储位置会移动附件。请先备份，避免多个应用同时修改这个文件夹。</p>
  </div>
  <fieldset id="hfControls">
    <div id="hfPrevious" hidden>
      <h3>上次导入</h3>
      <p id="hfLocation" translate="no" class="selectable"></p>
      <div id="hfLast" class="hint"></div>
    </div>
    <div class="flex">
      <button type="button" id="hfPick" class="primary">选择文件夹并扫描</button>
      <button type="button" id="hfScan" class="outline" hidden>重新扫描上次的文件夹</button>
      <button type="button" id="hfForget" class="link" hidden>忘记此文件夹</button>
    </div>
    <div id="hfPreview" class="information cloudPreview" hidden>
      <h3 id="hfSummary"></h3>
      <p id="hfRoot" class="selectable" translate="no"></p>
      <p id="hfExample" class="selectable" translate="no"></p>
      <div id="hfProblems" class="hint"></div>
      <p id="hfPolicy">如果同一篇文献在两处都有修改，Citeora 会保留本机版本，并将另一版另存为副本。</p>
      <p id="hfMissing" hidden>缺少附件时会先导入文献信息。等云盘下载完附件后，再次导入即可补齐。</p>
      <p id="hfAuto" hidden>你已开启自动同步或自动更新副本。新导入的资料也会在下次同步或更新时加入。</p>
      <button type="button" class="primary" id="hfPull">导入到本机</button>
    </div>
  </fieldset>
  <div id="hfMessage" class="hint selectable" role="status"></div>
</div>`

function summary({items,folders,available}){
  if(document.documentElement.lang==='en')return `${items} item${items===1?'':'s'} · ${folders} collection${folders===1?'':'s'} · ${available} PDF${available===1?'':'s'} to check`
  return `${items} 篇文献 · ${folders} 个分类 · ${available} 个 PDF 待检查`
}

function showWarnings(element,result){
  const counts=[
    [result.duplicates,'重复副本'],
    [result.conflicts,'已跳过的冲突文献'],
    [result.missing,'缺失附件'],
    [result.invalid,'无法读取的文献信息'],
    [result.offline,'尚未下载的文件'],
    [result.skipped,'其他已跳过的文件或文件夹']
  ]
  // The scan also flags two issues without dedicated counters.
  for(const line of result.warnings){
    const count=Number.parseInt(line,10)
    if(line.includes('个分类的名称或上级信息不一致'))counts.push([count,'层级不完整的分类'])
    if(line.includes('个 PDF 的文件名'))counts.push([count,'已跳过的无效 PDF'])
  }
  element.replaceChildren()
  for(const [count,label] of counts){
    if(!count)continue
    if(element.childNodes.length)element.append(' · ')
    const span=document.createElement('span')
    span.textContent=label
    element.append(span,' '+count)
  }
}

function folderError(error){
  const text=errorText(error)
  if(text.includes('目录发生变化'))return '目录发生变化，请等云盘同步完成后重新扫描。'
  if(text.includes('元数据总量'))return '文库太大，请分批选择分类文件夹导入。'
  if(text.includes('目录过深或过多'))return '文件夹太多，请选择具体的文库文件夹重新扫描。'
  if(text.includes('文库专用的子文件夹'))return '请选择存放鸿蒙文库的文件夹。'
  if(text.includes('目录链接'))return '无法打开这个文件夹。请在本机选择实际存放文献的文件夹。'
  if(text.includes('镜像'))return '正在同步文库或更新副本，请稍后再试。'
  return text
}

export async function folderDialog(refresh){
  let saved=await call('harmonyStatus'),working=false,ticket=''
  const form=modal('从鸿蒙文库文件夹导入',body,null,null,{wide:true,cancel:'关闭'})
  form.classList.add('cloudForm','sourceForm')
  const dialog=$('modal'),el=id=>form.querySelector('#'+id)
  const active=()=>form.isConnected&&dialog.open
  const message=(text,failed=false)=>{
    if(!active())return text&&notify(text,7500)
    el('hfMessage').textContent=text
    el('hfMessage').classList.toggle('error',failed)
  }
  function draw(){
    el('hfControls').disabled=working
    for(const id of ['hfPrevious','hfScan','hfForget'])el(id).hidden=!saved.root
    el('hfLocation').textContent=saved.root
    el('hfLast').replaceChildren()
    if(saved.time){
      const detail=document.createElement('span')
      detail.textContent=saved.last
      el('hfLast').append(new Date(saved.time).toLocaleString(document.documentElement.lang,{hour12:false})+' · ',detail)
    }
  }
  function preview(result){
    ticket=result.ticket
    el('hfSummary').textContent=summary(result)
    el('hfRoot').textContent=result.root
    el('hfExample').textContent=result.preview.join('\n')
    showWarnings(el('hfProblems'),result)
    el('hfPreview').hidden=false
    el('hfPull').hidden=el('hfPolicy').hidden=!result.items
    el('hfMissing').hidden=!result.items||!result.missing
    el('hfAuto').hidden=!result.items||!saved.auto
    el('hfPull').textContent=result.missing?'导入可用内容':'导入到本机'
    message(result.items?'扫描完成。确认导入后才会检查并复制 PDF，合并到本机文库。':
      '未找到可导入的文献。请检查是否选中了鸿蒙版的文库文件夹，并确认文件已下载到本机。',!result.items)
  }
  async function act(name){
    if(working)return
    working=true
    draw()
    const current=ticket
    ticket=''
    el('hfPreview').hidden=true
    try{
      if(name==='pull'){
        message('正在检查附件并导入文献，请勿关闭 Citeora。')
        const text=await call('harmonyPull',current)
        saved=await call('harmonyStatus')
        await refresh()
        message(text)
      }else if(name==='forget'){
        saved=await call('harmonyForget')
        message('已忘记此文件夹。本机文库和原文件均已保留。')
      }else{
        message('正在扫描文件夹。云盘可能需要下载部分文件。')
        const result=await call('harmonyScan',name)
        if(!result)return message('')
        if(!active())return call('harmonyDiscard',result.ticket)
        preview(result)
      }
    }catch(e){message(folderError(e),true)}
    finally{working=false;if(active())draw()}
  }
  el('hfPick').onclick=()=>act('pick')
  el('hfScan').onclick=()=>act('saved')
  el('hfForget').onclick=()=>act('forget')
  el('hfPull').onclick=()=>act('pull')
  dialog.addEventListener('close',()=>{if(ticket)call('harmonyDiscard',ticket)},{once:true})
  draw()
}
