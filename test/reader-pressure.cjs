'use strict'
// Offline stress check with a temporary SQLite profile and synthetic PDFs.
// Also accepts the path of an unpacked Citeora.exe as the first argument.
const { _electron }=require('playwright-core')
const { Library }=require('../src/core/library.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')

function sample(count, padding) {
  const content='0.4 0.6 0.9 rg 10 120 450 330 re f\n'
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count '+count+' /Kids ['+Array.from({length:count},(_,i)=>(5+i)+' 0 R').join(' ')+'] >>',
    '<< /Length '+content.length+' >>\nstream\n'+content+'endstream',
    '<< /Length '+padding+' >>\nstream\n'+' '.repeat(padding)+'\nendstream',
    ...Array(count).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << >> /Contents 3 0 R >>')
  ]
  let data='%PDF-1.4\n', table='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'
  for(const [i,obj] of objects.entries()){
    table+=String(data.length).padStart(10,'0')+' 00000 n \n'
    data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n'
  }
  return Buffer.from(data+table+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+data.length+'\n%%EOF\n')
}
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'Citeora-PdfStress-'))
const root=path.join(profile,'Library')
const count=12, pages=160
const errors=[]
let app,p
const ready=id=>p.waitForFunction(({id,pages})=>{
  const frame=document.querySelector('#readers iframe')
  return frame?.title==='Synthetic '+id && frame.contentWindow?.__pdfReady &&
      document.querySelector('.cr-total').textContent==='/ '+pages
},{id,pages})
const workingSet=()=>app.evaluate(({app})=>Math.round(app.getAppMetrics().filter(x=>x.type==='Tab')
  .reduce((n,x)=>n+x.memory.workingSetSize,0)/1024))
async function run(){
  const lib=new Library(root)
  try{
    const hash=lib.attach(sample(pages,8*1024*1024))
    for(let id=1;id<=count;id++)lib.save({hash,pdfName:'Sample.pdf',title:'Synthetic '+id})
    const invalid=lib.attach(Buffer.from('%PDF-1.4\n'+' '.repeat(256)+'%%EOF\n'))
    lib.save({hash:invalid,pdfName:'Damaged.pdf',title:'Damaged'})
  }finally{lib.close()}
  const exe=process.argv[2]
  app=await _electron.launch({
    executablePath:exe?path.resolve(exe):require('electron'),timeout:20000,
    args:[...(exe?[]:['.']),'--user-data-dir='+profile,'--disable-gpu']
  })
  p=await app.firstWindow()
  p.setDefaultTimeout(12000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('crash',()=>errors.push('Renderer crashed'))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await p.evaluate(()=>window.citeora.call('info'))).root,root)
  const samples=[await workingSet()]
  await p.evaluate(()=>{
    window.maxFrames=0
    new MutationObserver(()=>{
      window.maxFrames=Math.max(window.maxFrames,document.querySelectorAll('#readers iframe').length)
    }).observe(document.getElementById('readers'),{subtree:true,childList:true})
    window.openTest=id=>document.querySelector('.row[data-id="'+id+'"] [data-do=pdf]').click()
    window.tabTest=id=>document.querySelector('.tab[data-tab="'+id+'"]').click()
  })
  for(let id=1;id<=count;id++){
    await p.evaluate(id=>window.openTest(id),id)
    await ready(id)
    assert.equal(await p.locator('#readers iframe').count(),1)
    if(id===1){
      await p.locator('[data-command=next]').click()
      await p.waitForFunction(()=>document.querySelector('.cr-page').value==='2')
      await p.locator('[data-command=note]').click()
      const frame=p.frameLocator('#readers iframe')
      await frame.locator('.annotation-layer[data-page="2"]').click({position:{x:110,y:90}})
      await frame.locator('#note-editor-text').fill('Retain this note')
      // Intentionally leave the editor open when moving to the next tab.
    }
    samples.push(await workingSet())
  }
  assert.equal(await p.locator('.tab').count(),count+1)
  await p.evaluate(()=>window.tabTest(1))
  await ready(1)
  assert.equal(await p.inputValue('.cr-page'),'2')
  assert.equal(await p.evaluate(()=>JSON.parse(document.querySelector('#readers iframe').contentWindow.exportAnnotations())[0].text),'Retain this note')
  await p.evaluate(async()=>{
    const frame=document.querySelector('#readers iframe').contentWindow
    await Promise.all(Array.from({length:100},(_,i)=>frame.renderPage(i+1)))
    await frame.renderPage(135)
    frame.setZoom(4)
  })
  await p.waitForFunction(()=>{
    const frame=document.querySelector('#readers iframe').contentWindow
    const canvas=frame.document.querySelector('.page-shell[data-page="135"] canvas')
    return canvas?.width>1600 && frame.mountedPages.size<10
  })
  const canvases=await p.evaluate(()=>[...document.querySelector('#readers iframe').contentDocument.querySelectorAll('.page-shell canvas')]
    .filter(c=>c.width>1).map(c=>c.width*c.height))
  assert.ok(canvases.length>0&&canvases.length<10)
  assert.ok(canvases.every(n=>n<=8000000))
  await p.evaluate(async count=>{
    for(let i=0;i<75;i++){
      window.tabTest(1+(i%count))
      if(i%5===0)await new Promise(r=>setTimeout(r,12))
    }
    window.tabTest(2)
  },count)
  await ready(2)
  await p.evaluate(()=>window.openTest(13))
  await p.locator('.cr-progress',{hasText:'无法打开 PDF'}).waitFor()
  assert.equal(await p.locator('#readers iframe').count(),0)
  await p.evaluate(()=>window.tabTest(1))
  await ready(1)
  await p.evaluate(()=>window.tabTest('library'))
  await p.locator('#readers iframe').waitFor({state:'detached',timeout:26000})
  assert.equal(await p.evaluate(()=>window.maxFrames),1)
  assert.deepEqual(errors,[])
  const afterIdle=await workingSet()
  console.log(JSON.stringify({tabs:count,pages,paddedMiB:8,rapidSwitches:75,maxMounted:1,
    idleFrames:0,canvases:canvases.length,rendererWorkingSetSamplesMiB:samples,afterIdle,errors}))
}
run().catch(e=>{console.error(e,errors);process.exitCode=1}).finally(async()=>{
  if(app)await app.close()
  if(path.dirname(profile)===path.resolve(os.tmpdir())&&path.basename(profile).startsWith('Citeora-PdfStress-'))
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:250})
})
