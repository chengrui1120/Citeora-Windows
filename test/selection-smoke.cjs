'use strict'
// Real PDF.js text layers. Alternate columns by row on page one, group
// each column on page two, interleave prose and graphics on page three
// and copy and translate a sentence containing 1-bit image masks on page four.
const { _electron }=require('playwright-core')
const { Library }=require('../src/core/library.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
fs.mkdirSync(path.resolve('.scratch'),{recursive:true})
const profile=fs.mkdtempSync(path.resolve('.scratch','columns-'))
const root=path.join(profile,'Library')
// Hand-drawn synthetic stencils. Keep streams ASCII so the PDF cross-
// reference offsets below are byte offsets even on Windows.
function stencil(w,h,draw){
  const stride=Math.ceil(w/8),pixels=Buffer.alloc(stride*h,255)
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(draw(x,y))pixels[stride*y+(x>>3)]&=~(128>>(x%8))
  }
  const hex=pixels.toString('hex')+'>'
  return '<< /Type /XObject /Subtype /Image /ImageMask true /Width '+w+' /Height '+h+
    ' /BitsPerComponent 1 /Filter /ASCIIHexDecode /Length '+hex.length+' >>\nstream\n'+hex+'\nendstream'
}
function documentBytes(){
  const row=(x,y,s)=>'BT /F 12 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s+') Tj ET\n'
  const left=[],right=[]
  for(let i=1;i<=9;i++){
    left.push(row(43,738-17*i,'Left '+i+' sample for the first column'))
    const text=i===7?'Estimates of the parame-':i===8?'ter remain stable.':'Right '+i+' text in the second column'
    right.push(row(i===6?317:305,738-17*i,text))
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
  // Only the right-aligned numbers are selectable PDF text. The blank
  // space and the three-line derivation itself have no native caret.
  streams.push(Array.from({length:16},(_,i)=>row(43,790-16*i,'Left column must never be selected')).join('')+
    row(305,790,'Upper paragraph must stay clear')+row(305,774,'Another line above the selection')+
    row(305,742,'Right start of the display')+row(305,726,'can be written as')+
    symbols(320,700,19)+symbols(350,684,14)+symbols(360,668,12)+row(521,668,'(20)')+
    row(305,646,'where')+symbols(330,614,17)+row(521,614,'(21)')+
    row(305,584,'Right final line of text')+row(305,566,'Below the selected paragraph'))
  // X = 1 is not present in the PDF text layer, even as alternate text.
  streams.push(row(43,740,'Here')+
    'q 8.4 0 0 8 77 740 cm /G0 Do Q\nq 8 0 0 2.8 89 741.6 cm /G1 Do Q\n'+
    'q 4 0 0 8 101 740 cm /G2 Do Q\n'+row(110,740,'is a parame-')+
    row(43,723,'ter.')+row(43,695,'Outside selection'))
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 4 /Kids [4 0 R 5 0 R 6 0 R 7 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    ...[8,9,10,11].map(i=>'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 840] /Resources << /Font << /F 3 0 R >> '+
      (i===11?'/XObject << /G0 12 0 R /G1 13 0 R /G2 14 0 R >> ':'')+'>> /Contents '+i+' 0 R >>'),
    ...streams.map(s=>'<< /Length '+s.length+' >>\nstream\n'+s+'endstream'),
    stencil(74,71,(x,y)=>y<5||y>65?x<30||x>42:Math.abs(x-15-y*0.64)<6||Math.abs(x-57+y*0.7)<3),
    stencil(69,24,(_,y)=>y<4||y>19),
    stencil(35,69,(x,y)=>y>63||(x>12&&x<22)||(y<10&&x>=19-y*2.7&&x<22))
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
  assert.equal(await p.locator('#trText').inputValue(),captured.text.replaceAll('\n',' '))
  await p.keyboard.press('Escape')
  await p.locator('#modal').waitFor({state:'hidden'})
  await frame.evaluate(()=>window.getSelection().removeAllRanges())
}
async function checkMarginDrags(){
  const box=await p.locator('#readers iframe').boundingBox()
  const points=await frame.evaluate(()=>{
    const shell=document.querySelector('.page-shell'),s=shell.getBoundingClientRect()
    const viewport=shell._citeoraTextModel.viewport
    // Two points inside the left page margin, then the gutter just to
    // the left of the right column and the indent before its next line.
    return [[24,690],[24,673],[302,656],[311,639]].map(pair=>{
      const [x,y]=viewport.convertToViewportPoint(...pair)
      return [s.left+x,s.top+y]
    })
  })
  const move=i=>p.mouse.move(box.x+points[i][0],box.y+points[i][1],{steps:6})
  async function drag(from,to,expected){
    await move(from)
    await p.mouse.down()
    try{await move(to)}finally{await p.mouse.up()}
    await checkMenu()
    const chosen=await frame.evaluate(()=>JSON.parse(window.captureCurrentSelection()))
    assert.equal(chosen.text,expected,'include both endpoint lines when dragging in a margin')
    assert.equal(chosen.rects.length,2)
    const rects=chosen.position.rects
    assert.ok(rects.every(r=>from<2?r[2]<296:r[0]>=304),'stay in the starting column')
    await p.mouse.click(box.x+points[0][0],box.y+points[0][1])
    await frame.locator('#selection-actions').waitFor({state:'hidden'})
    await frame.waitForFunction(()=>getSelection().isCollapsed&&!document.querySelector('.selection-preview'))
    return rects
  }
  const left='Left 3 sample for the first column\nLeft 4 sample for the first column'
  const down=await drag(0,1,left)
  assert.deepEqual(await drag(1,0,left),down)
  await drag(2,3,'Right 5 text in the second column\nRight 6 text in the second column')
}
async function checkClipboard(chosen,raw,expected){
  assert.equal(chosen.text,raw)
  assert.equal(chosen.translation,raw)
  await checkMenu()
  const result=await frame.evaluate(()=>{
    // Quarantine the request from the desktop bridge and consume it in
    // this same JS turn. The Ctrl+C handler gets only a local DataTransfer.
    const bridge=window.CiteoraAnnotations
    try{
      window.CiteoraAnnotations=null
      document.querySelector('#selection-actions [data-action="copy"]').click()
      const toolbar=window.copyRequest
      const data=new DataTransfer()
      const event=new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:data})
      document.dispatchEvent(event)
      return {toolbar,keyboard:data.getData('text/plain'),handled:event.defaultPrevented,
        chinese:window.CiteoraPdfSelection.clipboardText('采样频率\n与信号模型。'),
        original:JSON.parse(window.captureCurrentSelection()).text}
    }finally{
      window.copyRequest=''
      window.CiteoraAnnotations=bridge
      window.getSelection().removeAllRanges()
    }
  })
  assert.deepEqual(result,{toolbar:expected,keyboard:expected,handled:true,chinese:'采样频率与信号模型。',original:raw})
}
async function openMaskPage(){
  await frame.evaluate(()=>window.renderPage(4))
  await frame.waitForFunction(()=>typeof window.CiteoraMathMasks?.read==='function' &&
    !!document.querySelector('.page-shell[data-page="4"]')?._citeoraTextModel?.mathReady)
  await frame.evaluate(()=>document.querySelector('.page-shell[data-page="4"]')._citeoraTextModel.mathReady)
}
async function checkCopyButton(button,expected){
  // Exercise the reader adapter and IPC. Stub only the final clipboard
  // write in this isolated app process, including for rendered formulas.
  await app.evaluate(({clipboard})=>{
    globalThis.testCopies=[]
    globalThis.originalCopy=clipboard.writeText
    clipboard.writeText=text=>{globalThis.testCopies.push(text)}
  })
  try{
    await button.click()
    for(let i=0;i<40&&!await app.evaluate(()=>globalThis.testCopies.length);i++)await p.waitForTimeout(50)
    assert.deepEqual(await app.evaluate(()=>globalThis.testCopies),[expected])
  }finally{
    await app.evaluate(({clipboard})=>{
      clipboard.writeText=globalThis.originalCopy
      delete globalThis.originalCopy
      delete globalThis.testCopies
    })
  }
}
async function checkMaskClipboard(){
  await openMaskPage()
  await checkClipboard(await select(4,'Here',0,'ter.',4),
    'Here is a parame-\nter.','Here $X=1$ is a parameter.')
  await select(4,'Here',0,'ter.',4)
  await checkCopyButton(frame.locator('#selection-actions [data-action="copy"]'),'Here $X=1$ is a parameter.')
  await frame.evaluate(()=>getSelection().removeAllRanges())
  // A clipped start on the other side of the image must omit the equation.
  await checkClipboard(await select(4,'is a parame-',0,'ter.',4),
    'is a parame-\nter.','is a parameter.')
}
async function checkDisplayEquations(){
  await frame.evaluate(async()=>{window.setZoom(1.25);await window.renderPage(3)})
  const box=await p.locator('#readers iframe').boundingBox()
  const points=await frame.evaluate(()=>{
    const shell=document.querySelector('.page-shell[data-page="3"]'),s=shell.getBoundingClientRect()
    const viewport=shell._citeoraTextModel.viewport
    // Cross the whitespace above (20), a graphic, the space beside a
    // short line, another equation and finally the following paragraph.
    return [[349,745],[405,729],[410,715],[410,703],[410,687],[410,671],[410,649],
      [410,633],[410,617],[410,601],[385,587]].map(pair=>{
      const [x,y]=viewport.convertToViewportPoint(...pair)
      return [s.left+x,s.top+y]
    })
  })
  const clear=async()=>{
    await frame.evaluate(()=>window.getSelection().removeAllRanges())
    await frame.locator('#selection-actions').waitFor({state:'hidden'})
  }
  async function drag([start,...steps]){
    await clear()
    await p.mouse.move(box.x+start[0],box.y+start[1])
    await p.mouse.down()
    try{
      for(const [x,y] of steps){
        await p.mouse.move(box.x+x,box.y+y,{steps:3})
        const boxes=await frame.evaluate(async()=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
          const shell=document.querySelector('.page-shell[data-page="3"]'),s=shell.getBoundingClientRect()
          const viewport=shell._citeoraTextModel.viewport
          return Array.from(document.querySelectorAll('.selection-preview'),el=>{
            const r=el.getBoundingClientRect()
            return viewport.convertToPdfPoint(r.left-s.left,r.top-s.top)
          })
        })
        assert.ok(boxes.length&&boxes.every(([left,top])=>left>=304&&top<=754&&top>=580),
          'drag preview left the selected paragraph or jumped to the other column at '+[x,y])
      }
    }finally{await p.mouse.up()}
    await checkMenu()
    return frame.evaluate(()=>JSON.parse(window.captureCurrentSelection()))
  }
  const down=await drag(points),up=await drag(points.slice().reverse())
  assert.equal(down.text,'start of the display\ncan be written as\n(20)\nwhere\n(21)\nRight final')
  assert.equal(up.text,down.text)
  assert.deepEqual(up.position,down.position)
  const contains=(r,x,y)=>r[0]<=x&&x<=r[2]&&r[1]<=y&&y<=r[3]
  const onEquation=await drag(points.slice(0,4))
  assert.ok(onEquation.text.includes('(20)')&&!onEquation.text.includes('where'))
  assert.ok(onEquation.position.rects.some(r=>contains(r,410,703)),'release on the first line of the graphic')
  await clear()
  const capture=await select(3,'Right start',6,'Right final',11)
  assert.equal(capture.text,down.text)
  assert.equal(capture.translation,down.text)
  assert.deepEqual(capture.rects,down.position.rects)
  const graphics=capture.rects.filter((_,i)=>down.ranges[0].rects[i].equation)
  for(const y of [703,687,671,617]){
    assert.ok(graphics.some(r=>contains(r,410,y)&&r[2]<519),'missing display line or merged with its number')
  }
  assert.ok(capture.rects.every(r=>r[0]>=304&&!contains(r,410,715)),'preserve the gutter and blank lines')
  await checkMenu()
  await frame.locator('#selection-actions [data-action="textHighlight"]').click()
  await frame.waitForFunction(()=>JSON.parse(window.exportAnnotations()).length===4)
  return capture
}
const setAuto=enabled=>p.evaluate(pdfAuto=>window.citeora.call('translationSave',{
  provider:'mtranserver',endpoint:'http://localhost:8989/translate',
  source:'en',target:'zh-CN',pdfAuto,pdfDelay:300,pdfMin:3,pdfWords:false
}),enabled)
async function checkAuto(){
  await app.evaluate(()=>{
    globalThis.testRequests=[]
    globalThis.fetch=async (url,config)=>{
      if(String(url)!=='http://localhost:8989/translate')throw Error('Unexpected network access')
      const text=JSON.parse(config.body).text
      globalThis.testRequests.push(text)
      // Retain the formula placeholder without depending on its spelling.
      const result=text.startsWith('Here ')?
        text.replace(/^Here\s*/,'这里').replace(/\s*is a parameter\.$/,'是参数。'):'译文示例'
      return Response.json({result})
    }
  })
  await setAuto(true)
  await select(1,'Left 1',7,'Left 1',13)
  await p.waitForTimeout(460)
  assert.deepEqual(await app.evaluate(()=>globalThis.testRequests),[])
  await select(1,'Right 1',0,'Right 2',12)
  await frame.locator('#selection-actions').waitFor({state:'visible'})
  const chosen=await select(1,'Left 1',7,'Left 3',13)
  await p.locator('.cr-result',{hasText:'译文示例'}).waitFor()
  assert.deepEqual(await app.evaluate(()=>globalThis.testRequests),[chosen.text.replaceAll('\n',' ')])
  await p.locator('[data-command=hideTranslation]').click()
  await p.locator('.cr-translation').waitFor({state:'hidden'})
}
async function checkMaskTranslation(){
  const source='Here $X=1$ is a parameter.',translated='这里$X=1$是参数。'
  async function checkRendered(container){
    const math=p.locator(container+' .katex .katex-html')
    await math.waitFor({state:'visible'})
    assert.equal((await math.textContent()).replace(/\s/g,''),'X=1')
  }
  async function clearSelection(){
    await frame.evaluate(()=>window.getSelection().removeAllRanges())
    await frame.locator('#selection-actions').waitFor({state:'hidden'})
  }
  await clearSelection()
  await frame.evaluate(()=>window.setViewMode('continuous'))
  await openMaskPage()
  await app.evaluate(()=>{globalThis.testRequests=[]})
  await select(4,'Here',0,'ter.',4)
  await checkRendered('.cr-result')
  await checkCopyButton(p.locator('[data-command=copyTranslation]'),translated)
  await p.locator('[data-command=hideTranslation]').click()
  await setAuto(false)
  for(const button of [frame.locator('#selection-actions [data-action=translate]'),p.locator('[data-command=translate]')]){
    await clearSelection()
    await select(4,'Here',0,'ter.',4)
    await checkMenu()
    await button.click()
    await checkRendered('#trSourcePreview')
    assert.equal(await p.locator('#trText').inputValue(),source)
    await p.locator('#modal [type=submit]').click()
    await checkRendered('#trResultPreview')
    assert.equal(await p.locator('#trResult').inputValue(),translated)
    await checkCopyButton(p.locator('#trCopy'),translated)
    await p.keyboard.press('Escape')
    await p.locator('#modal').waitFor({state:'hidden'})
  }
  const requests=await app.evaluate(()=>globalThis.testRequests)
  assert.equal(requests.length,3)
  for(const text of requests){
    assert.match(text,/^Here .+ is a parameter\.$/)
    assert.doesNotMatch(text,/\$|X\s*=\s*1/)
  }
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
  await checkMarginDrags()
  await checkClipboard(await select(1,'Right 6',0,'ter remain stable.',17),
    'Right 6 text in the second column\nEstimates of the parame-\nter remain stable',
    'Right 6 text in the second column Estimates of the parameter remain stable')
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
  const display=await checkDisplayEquations()
  await checkMaskClipboard()
  await frame.evaluate(()=>window.renderPage(1))
  await p.locator('[data-command=close]').click()
  await p.locator('#library:visible').waitFor()
  const saved=await p.evaluate(()=>window.citeora.call('reader',1))
  assert.deepEqual(saved.annotations.map(a=>a.type),['textHighlight','underline','strikeout','textHighlight'])
  assert.deepEqual(saved.annotations[0].position.rects,first.rects)
  assert.equal(saved.annotations[1].text,reverse.text)
  assert.equal(saved.annotations[3].text,display.text)
  assert.deepEqual(saved.annotations[3].position,{pageIndex:2,rects:display.rects})
  await open()
  await frame.evaluate(()=>window.renderPage(1))
  await frame.waitForFunction(()=>document.querySelectorAll('.page-shell[data-page="1"] .annotation.text-highlight').length===7)
  await frame.evaluate(()=>window.setViewMode('spread'))
  assert.equal((await checkFormula()).text,formula.text)
  const spread=await select(1,'Left 2',7,'Left 4',13)
  assert.equal(spread.rects.length,3)
  assert.ok(spread.rects.every(r=>r[2]<296)&&!spread.text.includes('Right'))
  const cross=await frame.evaluate(()=>{
    const [a,b]=[...document.querySelectorAll('.page-shell')].slice(0,2).map(s=>s._citeoraTextModel.chars)
    const start=a[a.length-6], end=b[7]
    window.getSelection().setBaseAndExtent(start.node,start.domStart,end.node,end.domEnd)
    return JSON.parse(window.captureCurrentSelection())
  })
  assert.deepEqual(cross.positions.map(c=>c.pageIndex),[0,1])
  assert.equal(cross.text,'column\nArticle')
  await checkAuto()
  await checkMaskTranslation()
  assert.deepEqual(errors,[])
  console.log('PASS two-column selection, margin drags, clipboard text and mask LaTeX, inline and display equations, drag preview, toolbar clearance, reverse drag, explicit column crossing, zoom, saved annotations, reload, manual and automatic translation with rendered math and LaTeX copy')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await app?.close()})
