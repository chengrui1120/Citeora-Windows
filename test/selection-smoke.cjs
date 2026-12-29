'use strict'
// Real PDF.js text layers. Both pages look alike, but the content streams
// alternate columns by row on page one and group each column on page two.
const { _electron }=require('playwright-core')
const { Library }=require('../src/core/library.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
fs.mkdirSync(path.resolve('.scratch'),{recursive:true})
const profile=fs.mkdtempSync(path.resolve('.scratch','columns-'))
const root=path.join(profile,'Library')
function documentBytes(){
  const row=(x,y,s)=>'BT /F 12 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s+') Tj ET\n'
  const left=[],right=[]
  for(let i=1;i<=9;i++){
    left.push(row(43,738-17*i,'Left '+i+' sample for the first column'))
    right.push(row(305,738-17*i,'Right '+i+' text in the second column'))
  }
  const header=row(45,773,'Article title spanning both columns on this page of the journal')
  const streams=[left.map((v,i)=>v+right[i]).join(''),left.concat(right).join('')].map(s=>header+s)
  // Like older typeset journals, draw the equations as graphics. Stagger
  // the baseline slightly so a raw Y sort would read the suffix first.
  const symbols=(x,y,count)=>Array.from({length:count},(_,i)=>{
    const at=x+10*i
    return at+' '+y+' m '+(at+6)+' '+(y+7)+' l '+at+' '+(y+7)+' m '+(at+6)+' '+y+' l S\n'
  }).join('')
  streams[1]+=row(43,552,'First part')+symbols(119,552,4)+row(161,552.2,'second part')+
    '128 544 m 134 548 l 128 548 m 134 544 l S\n'+
    symbols(43,534,5)+row(96,534,'middle section')+symbols(201,534,9)+
    row(43,516,'Short.')+row(55,498,'Final sentence')+
    [552,534,516,498].map(y=>row(305,y,'Adjacent column must stay clear')).join('')
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [4 0 R 5 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    ...[6,7].map(i=>'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << /Font << /F 3 0 R >> >> /Contents '+i+' 0 R >>'),
    ...streams.map(s=>'<< /Length '+s.length+' >>\nstream\n'+s+'endstream')
  ]
  let data='%PDF-1.4\n',table='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'
  for(const [i,obj] of objects.entries()){
    table+=String(data.length).padStart(10,'0')+' 00000 n \n'
    data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n'
  }
  return Buffer.from(data+table+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+data.length+'\n%%EOF\n')
}
let app,p,frame
const errors=[]
async function select(page,start,offset,end,limit){
  return frame.evaluate(({page,start,offset,end,limit})=>{
    const shell=document.querySelector('.page-shell[data-page="'+page+'"]')
    const chars=shell._citeoraTextModel.chars
    const text=chars.map(c=>c.c).join('')
    const a=chars[text.indexOf(start)+offset],b=chars[text.indexOf(end)+limit]
    window.getSelection().setBaseAndExtent(a.node,a.domStart,b.node,b.domStart)
    const captured=JSON.parse(window.captureCurrentSelection())
    return {text:captured?.text,rects:captured?.positions[0].rects,translation:JSON.parse(window.getSelectionText()).text}
  },{page,start,offset,end,limit})
}
async function open(){
  await p.locator('.row[data-id="1"] [data-do=pdf]').click()
  await p.waitForFunction(()=>document.querySelector('#readers iframe')?.contentWindow?.__pdfReady)
  frame=p.frames().find(f=>f.url().includes('pdf_viewer.html'))
  await frame.waitForFunction(()=>document.querySelector('.page-shell')?._citeoraTextModel?.chars.length>0)
}
async function checkMenu(){
  await frame.locator('#selection-actions').waitFor({state:'visible'})
  const clear=await frame.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const menu=document.querySelector('#selection-actions').getBoundingClientRect()
    const boxes=Array.from(document.querySelectorAll('.selection-preview'),el=>el.getBoundingClientRect())
    return menu.width>0&&menu.top>=0&&menu.bottom<=innerHeight&&menu.left>=0&&menu.right<=innerWidth&&
      boxes.length>0&&boxes.every(r=>r.right<=menu.left||r.left>=menu.right||r.bottom<=menu.top||r.top>=menu.bottom)
  })
  assert.ok(clear,'toolbar must stay on screen and clear of the selected lines')
}
async function checkFormula(){
  const capture=await select(2,'First part',2,'Final sentence',5)
  assert.equal(capture.text,'rst part second part\nmiddle section\nShort.\nFinal')
  assert.equal(capture.translation,capture.text)
  assert.equal(capture.rects.length,5)
  const [a,sub,b,c,d]=capture.rects
  assert.ok(sub[0]>120&&sub[2]<140&&sub[3]<=a[1]+0.1&&sub[1]>=b[3]-0.1,'cover the lower limit only')
  const counts=await frame.evaluate(()=>{
    const captured=JSON.parse(window.captureCurrentSelection())
    return ['textHighlight','underline','strikeout'].map(kind=>positionsForMark(captured,kind)[0].rects.length)
  })
  assert.deepEqual(counts,[5,4,4],'underline and strikeout must follow the text baseline only')
  assert.ok(Math.abs(a[0]-57.4)<1&&a[2]>238,'first line includes the suffix but not the initial letters')
  assert.ok(b[0]<45&&b[2]>285&&b[2]<296,'include inline drawings at both edges without crossing the gutter')
  assert.ok(c[2]<90,'short line must not be extended to the column edge')
  assert.ok(Math.abs(d[0]-55)<1&&Math.abs(d[2]-91)<1,'preserve the indent and partial end')
  const reverse=await select(2,'Final sentence',5,'First part',2)
  assert.deepEqual(reverse,capture)
  const isolated=await select(2,'middle section',1,'middle section',9)
  assert.equal(isolated.text,'iddle se')
  assert.ok(isolated.rects.length===1&&isolated.rects[0][0]>102&&isolated.rects[0][2]<162)
  return capture
}
async function checkGesture(){
  const box=await p.locator('#readers iframe').boundingBox()
  const point=async (key,offset)=>frame.evaluate(({key,offset})=>{
    const shell=document.querySelector('.page-shell'),m=shell._citeoraTextModel
    const i=m.chars.map(c=>c.c).join('').indexOf(key)+offset
    const r=m.chars[i].rawRect,s=shell.getBoundingClientRect()
    return [s.left+r.left+1,s.top+r.centerY]
  },{key,offset})
  const [x,y]=await point('Right 4',12),[u,v]=await point('Right 2',6)
  await p.mouse.move(box.x+x,box.y+y)
  await p.mouse.down()
  await p.mouse.move(box.x+u,box.y+v,{steps:10})
  await p.mouse.up()
  await frame.locator('#selection-actions').waitFor({state:'visible'})
  const captured=await frame.evaluate(()=>JSON.parse(window.captureCurrentSelection()))
  assert.equal(captured.text,'2 text in the second column\nRight 3 text in the second column\nRight 4 text')
  assert.equal(await frame.locator('.selection-preview').count(),3)
  await checkMenu()
  await frame.locator('#selection-actions [data-action="translate"]').click()
  assert.equal(await p.locator('#trText').inputValue(),captured.text)
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({state:'hidden'})
  await frame.evaluate(()=>window.getSelection().removeAllRanges())
}
async function checkAuto(){
  await app.evaluate(()=>{
    globalThis.testRequests=[]
    globalThis.fetch=async (url,config)=>{
      if(String(url)!=='http://localhost:8989/translate')throw Error('Unexpected network access')
      globalThis.testRequests.push(JSON.parse(config.body).text)
      return Response.json({result:'译文示例'})
    }
  })
  await p.evaluate(()=>window.citeora.call('translationSave',{provider:'mtranserver',endpoint:'http://localhost:8989/translate',
    source:'en',target:'zh-CN',pdfAuto:true,pdfDelay:300,pdfMin:3,pdfWords:false}))
  await select(1,'Left 1',7,'Left 1',13)
  await p.waitForTimeout(460)
  assert.deepEqual(await app.evaluate(()=>globalThis.testRequests),[])
  await select(1,'Right 1',0,'Right 2',12)
  await frame.locator('#selection-actions').waitFor({state:'visible'})
  const chosen=await select(1,'Left 1',7,'Left 3',13)
  await p.locator('.cr-result',{hasText:'译文示例'}).waitFor()
  assert.deepEqual(await app.evaluate(()=>globalThis.testRequests),[chosen.text])
  await p.locator('[data-command=hideTranslation]').click()
  await p.locator('.cr-translation').waitFor({state:'hidden'})
}
async function run(){
  const lib=new Library(root)
  try{lib.save({hash:lib.attach(documentBytes()),pdfName:'Columns.pdf',title:'Two columns'})}
  finally{lib.close()}
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),
    args:[...(exe?[]:['.']),'--user-data-dir='+profile,'--disable-gpu'],timeout:20000})
  p=await app.firstWindow()
  p.setDefaultTimeout(11000)
  p.on('pageerror',e=>errors.push(e.message))
  await p.locator('[data-nav=all]').waitFor()
  assert.equal((await p.evaluate(()=>window.citeora.call('info'))).root,root)
  await open()
  await checkGesture()
  const first=await select(1,'Left 1',7,'Left 3',13)
  await checkMenu()
  assert.ok(Math.abs(first.rects[0][2] - 287.8) < 0.6,'selected line should reach the last printed glyph')
  assert.ok(Math.abs(first.rects[2][2] - (43+13*7.2)) < 0.6,'partial last line should stop at the requested offset')
  assert.equal(first.text,'sample for the first column\nLeft 2 sample for the first column\nLeft 3 sample')
  assert.equal(first.translation,first.text)
  assert.equal(first.rects.length,3)
  assert.ok(first.rects.every(r=>r[2]<296))
  await frame.locator('#selection-actions [data-action="textHighlight"]').click()
  await frame.waitForFunction(()=>document.querySelectorAll('.annotation.text-highlight').length===3)
  const reverse=await select(1,'Right 5',12,'Right 2',6)
  assert.equal(reverse.rects.length,4)
  assert.equal(reverse.translation,reverse.text)
  assert.ok(!reverse.text.includes('Left')&&reverse.rects.every(r=>r[0]>=304))
  await p.locator('[data-command=underline]').click()
  await frame.waitForFunction(()=>JSON.parse(window.exportAnnotations()).length===2)
  const both=await select(1,'Left 9',7,'Right 1',12)
  assert.equal(both.text,'sample for the first column\nRight 1 text')
  assert.equal(both.rects.length,2)
  await frame.evaluate(()=>window.getSelection().removeAllRanges())
  await p.locator('[data-command=in]').click()
  await frame.waitForFunction(()=>document.querySelector('.page-shell')?._citeoraTextModel?.viewport.scale===Number(window.zoomScale))
  const again=await select(1,'Left 1',7,'Left 3',13)
  assert.equal(again.text,first.text)
  assert.ok(again.rects.every((r,i)=>r.every((v,j)=>Math.abs(first.rects[i][j]-v)<1.5)))
  await frame.evaluate(()=>window.renderPage(2))
  const formula=await checkFormula()
  const col=await select(2,'Right 2',2,'Right 4',9)
  assert.ok(col.rects.length===3&&col.rects.every(r=>r[0]>=304)&&!col.text.includes('Left'))
  await frame.evaluate(()=>window.createAnnotationFromSelection('#ff6600','strikeout'))
  await p.locator('[data-command=close]').click()
  await p.locator('#library:visible').waitFor()
  const saved=await p.evaluate(()=>window.citeora.call('reader',1))
  assert.deepEqual(saved.annotations.map(a=>a.type),['textHighlight','underline','strikeout'])
  assert.deepEqual(saved.annotations[0].position.rects,first.rects)
  assert.equal(saved.annotations[1].text,reverse.text)
  await open()
  await frame.evaluate(()=>window.renderPage(1))
  await frame.waitForFunction(()=>document.querySelectorAll('.page-shell[data-page="1"] .annotation.text-highlight').length===7)
  await frame.evaluate(()=>window.setViewMode('spread'))
  assert.equal((await checkFormula()).text,formula.text)
  const spread=await select(1,'Left 2',7,'Left 4',13)
  assert.equal(spread.rects.length,3)
  assert.ok(spread.rects.every(r=>r[2]<296)&&!spread.text.includes('Right'))
  const cross=await frame.evaluate(()=>{
    const [a,b]=[...document.querySelectorAll('.page-shell')].map(s=>s._citeoraTextModel.chars)
    const start=a[a.length-6], end=b[7]
    window.getSelection().setBaseAndExtent(start.node,start.domStart,end.node,end.domEnd)
    return JSON.parse(window.captureCurrentSelection())
  })
  assert.deepEqual(cross.positions.map(c=>c.pageIndex),[0,1])
  assert.equal(cross.text,'column\nArticle')
  await checkAuto()
  assert.deepEqual(errors,[])
  console.log('PASS two-column selection, inline graphics, toolbar clearance, reverse drag, explicit column crossing, zoom, saved annotations, reload, manual and automatic translation')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await app?.close()})
