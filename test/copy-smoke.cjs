'use strict'
const { _electron }=require('playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const root=path.resolve('.scratch','copy-flow-'+Date.now())
const profile=path.join(root,'profile')
fs.mkdirSync(root,{recursive:true})
let app,p
const errors=[]
const click=selector=>p.locator(selector).first().click()
const close=async()=>{await p.keyboard.press('Escape');await p.locator('#modal').waitFor({state:'hidden'})}
const shot=name=>p.locator('#modal').screenshot({path:path.join(root,name+'.png'),scale:'css'})
const call=name=>p.evaluate(name=>window.citeora.call(name),name)
const repositoryURL='https://github.com/chengrui1120/Citeora-Windows'
async function checkRepository(cn,keyboard){
  const link=p.getByRole('link',{name:cn?'GitHub 仓库':'GitHub repository',exact:true})
  assert.equal(await link.getAttribute('href'),repositoryURL)
  assert.equal(await link.getAttribute('title'),cn?'在系统浏览器中打开':'Open in default browser')
  const pageBefore=p.url()
  if(keyboard)await link.press('Enter')
  else await link.locator('svg').click()
  await p.waitForFunction(()=>document.querySelector('#modal').open)
  assert.deepEqual(await app.evaluate(()=>globalThis.__externalLinks.splice(0)),[repositoryURL])
  assert.equal(p.url(),pageBefore)
}
const forbidden=/调试|开发者|开发和构建|开发环境|联调|真实账号|本地构建|API 调用|技术验证|系统测试|单元测试|测试样例|构建环境|npm (?:run|test)|Electron|Node\.js|SQLite|PDF\.js|协议栈|OAuth|PKCE|If-Match|ETag|metadata\.json|library\.citeora|\.citeora-sync|云端索引|拉取|镜像|回环地址|元数据|分片|快照|传播删除|[a-z]+:\/\/localhost:\d+|\.cjs\b|\]\(https?:/
async function settings(idx,action){
  await click('footer [data-do=settings]')
  await click('[data-section="'+idx+'"]')
  if(action)await click('[data-settings-action="'+action+'"]')
}
const missing=[]
async function review(name,lang,required){
  const out=await p.locator('#modal').evaluate(node=>{
    const visible=[...node.querySelectorAll('input,textarea,button,[title]')].filter(el=>el.checkVisibility())
    const fragments=visible.flatMap(el=>[el.title,el.placeholder,el.getAttribute('aria-label')]).filter(Boolean)
    // innerText may include each option in a closed drop-down. Test the selected value as well.
    const selected=[...node.querySelectorAll('select')].filter(el=>el.checkVisibility()).map(el=>el.selectedOptions[0]?.textContent||'')
    const overflow=[...node.querySelectorAll('.dialogBody,footer,.settingsLayout main')].some(el=>el.scrollWidth>el.clientWidth+3)
    return {text:[node.innerText,...fragments,...selected].join('\n'),overflow}
  })
  const text=out.text
  fs.writeFileSync(path.join(root,lang+'-'+name+'.txt'),text)
  assert.doesNotMatch(text,forbidden,name)
  if(required)assert.match(text,required,name)
  assert.equal(out.overflow,false,'Horizontal overflow in '+lang+' '+name)
  if(lang==='en'){
    const leaks=[...new Set(text.replaceAll('简体中文','').split('\n').filter(line=>/[\u3400-\u9fff]/.test(line)))]
    if(leaks.length)missing.push({name,leaks})
  }
  return text
}
async function run(){
  console.log('Copy review',root)
  const exe=process.argv[2]
  app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args:[...(exe?[]:['.']),'--disable-gpu','--user-data-dir='+profile],timeout:16000})
  p=await app.firstWindow()
  p.setDefaultTimeout(6000)
  p.on('pageerror',error=>errors.push(error.message))
  await p.locator('[data-nav=all]').waitFor()
  const info=await call('info')
  assert.equal(info.root,path.join(profile,'Library'))
  assert.equal(info.version,require('../package.json').version)
  await app.evaluate(({shell})=>{
    globalThis.__externalLinks=[]
    shell.openExternal=async url=>{globalThis.__externalLinks.push(url)}
  })
  assert.doesNotMatch(await p.innerText('body'),forbidden)
  for(const lang of ['zh','en']){
    const cn=lang==='zh'
    await settings(0)
    if(!cn){
      await p.selectOption('[name=language]','en')
      await p.waitForFunction(()=>document.documentElement.lang==='en')
    }
    for(let i=0;i<8;i++){
      await click('[data-section="'+i+'"]')
      const copy=await review('section-'+i,lang)
      if(i===0)await shot('layout-'+lang)
      if(i===1)await shot('subscriptions-'+lang)
      if(i===3)assert.doesNotMatch(copy,/\bauto\b|zh-CN/i)
      if(i===5){
        assert.match(copy,cn?/从鸿蒙文库文件夹导入/:/Import a HarmonyOS library folder/)
        await shot('sync-settings-'+lang)
      }
      if(i===7){
        assert.ok(copy.includes('Windows '+info.version+' · x64'))
        await shot('about-'+lang)
        await checkRepository(cn,false)
      }
    }
    await click('[data-settings-action="guide"]')
    await p.locator('.userGuide').waitFor()
    assert.equal(await p.locator('.userGuide details').count(),7)
    await shot('guide-'+lang)
    await checkRepository(cn,true)
    await p.locator('.userGuide details').evaluateAll(elements=>elements.forEach(d=>d.open=true))
    await review('guide',lang,cn?/确认同步阅读记录/:/Sync reading records/)
    await close()
    for(const [idx,action,id] of [[1,'mirror','#mirrorRun'],[3,'translation-settings','#trServiceInfo'],[4,'ai-settings','.aiSettings'],[5,'harmony-source','#hfPick'],[5,'huawei-account','#hwLogin'],[5,'cloud','#runCloud']]){
      await settings(idx,action)
      await p.locator(id).first().waitFor()
      const text=await review(action,lang)
      if(action==='translation-settings'){
        for(const provider of ['mymemory','deepl','openai','libre']){
          await p.selectOption('#modal [name=provider]',provider)
          await review('translation-'+provider,lang)
        }
      }
      if(action==='huawei-account'){
        assert.equal(await p.isVisible('#hwId'),false)
        assert.doesNotMatch(text,/Client ID|回调地址|AppGallery Connect/)
        await click('#hwAdvanced > summary')
        assert.ok(await p.isVisible('#hwId'))
        assert.ok(await p.isVisible('#hwUri'))
        await click('#hwAdvanced > summary')
        await p.selectOption('#hwContainer','drive')
        await review('huawei-drive',lang,cn?/不能更改或删除/:/cannot change or delete/i)
      }
      if(action==='cloud'){
        assert.match(text,cn?/同步 Windows 文库/:/Sync Windows library/)
        assert.match(text,cn?/预览批注和进度/:/Preview reading changes/)
        await shot('sync-options-'+lang)
        await p.fill('#davServer','https://sync.invalid/')
        await click('#pullLegacy')
        const confirm=await review('import-confirm',lang,cn?/不会更改云端内容/:/will not change the cloud library/)
        assert.match(confirm,/https:\/\/sync\.invalid\/Citeora\//)
        await click('#cloudBack')
        await click('#huaweiMode')
        await review('huawei-folder',lang)
        await click('#folderMode')
        await review('cloud-folder',lang)
      }
      await close()
    }
  }
  assert.equal((await call('cloudStatus')).configured,false)
  assert.equal((await call('huaweiStatus')).connected,false)
  assert.deepEqual(errors,[])
  if(missing.length)console.log(JSON.stringify(missing))
  assert.equal(missing.length,0,'Untranslated user interface')
  console.log('PASS Chinese and English settings, guide, translation, AI, copy, cloud options, import confirmation and advanced sign-in fields')
}
run().catch(async error=>{
  console.error(error)
  process.exitCode=1
  if(p&&!p.isClosed())await p.screenshot({path:path.join(root,'error.png'),scale:'css'}).catch(()=>{})
}).finally(async()=>{if(app)await app.close().catch(()=>{})})

