import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { tools } from '../factory/assistant-actions.mjs'

const root = new URL('../',import.meta.url)
const guideUrl = new URL('docs/MCP_GUIDE.md',root)
const galleryUrl = new URL('docs/assets/mcp-demos.html',root)
const read = url => readFileSync(url,'utf8')

function makeSut(t) {
  const dom = new JSDOM(read(galleryUrl),{url:galleryUrl.href,runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const {document} = dom.window
  assert.equal(document.querySelector('script[src],link[rel=stylesheet],iframe,video,audio'),null)
  for(const node of document.querySelectorAll('[src]'))assert.match(node.getAttribute('src'),/^data:/)
  assert.doesNotMatch(document.documentElement.innerHTML,/@import\s|url\(\s*['"]?https?:/i)
  const figures = [...document.querySelectorAll('figure')].filter(figure=>figure.querySelector('a[download]'))
  assert.equal(figures.length,4)
  for(const figure of figures){
    assert.ok(figure.querySelector('figcaption')?.textContent.trim())
    const still = figure.querySelector('svg,img[alt]')
    assert.ok(still,'Each demo needs a static alternative before scripts run')
    assert.ok(still.getAttribute('alt')?.trim()||still.getAttribute('aria-label')?.trim()||still.querySelector('title')?.textContent.trim())
    assert.equal(figure.querySelector('img[src^="data:image/gif"]'),null)
  }
  const scripts = [...document.querySelectorAll('script:not([src])')].filter(script=>!script.type||script.type==='text/javascript')
  assert.ok(scripts.length)
  for(const script of scripts)dom.window.eval(script.textContent)
  document.dispatchEvent(new dom.window.Event('DOMContentLoaded'))
  return {document,figures}
}

function inspectGif(bytes) {
  assert.equal(bytes.subarray(0,6).toString('ascii'),'GIF89a')
  const width=bytes.readUInt16LE(6),height=bytes.readUInt16LE(8)
  assert.ok(width>0&&height>0&&width<=2048&&height<=2048)
  const tableSize=flags=>flags&128?3*(2**((flags&7)+1)):0
  let offset=13+tableSize(bytes[10]),frames=0,duration=0,delay=0
  function blocks(){
    let size=0
    while(true){
      assert.ok(offset<bytes.length,'Missing GIF block terminator')
      const length=bytes[offset++]
      if(!length)return size
      offset+=length;size+=length
      assert.ok(offset<=bytes.length,'Truncated GIF data')
    }
  }
  while(offset<bytes.length){
    const marker=bytes[offset++]
    if(marker===0x3b){
      assert.equal(offset,bytes.length)
      assert.ok(frames>=2,'Expected multiple animation frames')
      assert.ok(duration>0&&duration<=3000,'Expected a short demo of at most 30 seconds')
      return {width,height,frames,duration}
    }
    if(marker===0x21){
      const label=bytes[offset++]
      if(label===0xf9){
        assert.equal(bytes[offset],4)
        delay=bytes.readUInt16LE(offset+2)
      }
      blocks();continue
    }
    assert.equal(marker,0x2c,'Expected a GIF image descriptor')
    const left=bytes.readUInt16LE(offset),top=bytes.readUInt16LE(offset+2)
    const w=bytes.readUInt16LE(offset+4),h=bytes.readUInt16LE(offset+6)
    assert.ok(w>0&&h>0&&left+w<=width&&top+h<=height)
    offset+=9+tableSize(bytes[offset+8])
    const codeSize=bytes[offset++]
    assert.ok(codeSize>=2&&codeSize<=8)
    assert.ok(blocks()>0)
    assert.ok(delay>0,'Each animation frame needs a positive delay')
    frames++;duration+=delay;delay=0
  }
  assert.fail('Missing GIF trailer')
}

function localLinks(markdown,base){
  return [...markdown.matchAll(/!?\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g)]
    .map(match=>match[1]).filter(target=>!target.startsWith('#')&&!/^[a-z][a-z\d+.-]*:/i.test(target))
    .map(target=>new URL(target,base))
}

test('the bilingual README leads to a practical guide with local destinations and supported tools',()=>{
  const readmeUrl=new URL('README.md',root)
  const readme=read(readmeUrl),guide=read(guideUrl)
  assert.ok(localLinks(readme,readmeUrl).some(url=>url.pathname===guideUrl.pathname))
  const links=localLinks(guide,guideUrl)
  assert.ok(links.some(url=>url.pathname===galleryUrl.pathname))
  for(const url of links){
    assert.ok(url.href.startsWith(root.href),'Guide links must stay in the repository')
    assert.ok(statSync(url).isFile()||statSync(url).isDirectory())
    assert.doesNotMatch(url.pathname,/\.gif$/i,'Generated demos must link to the checked-in gallery')
    if(url.pathname===galleryUrl.pathname&&url.hash){
      const dom=new JSDOM(read(galleryUrl))
      try { assert.ok(dom.window.document.getElementById(decodeURIComponent(url.hash.slice(1))),url.hash) }
      finally { dom.window.close() }
    }
  }
  for(const name of ['OpenBot','Stably Orca','OpenAI Dot','Codex','Claude Code','Gemini','agy','stdio','tools/list','workspaceBranch','revision','draftOnly','nextOffset'])assert.ok(guide.includes(name),name)
  for(const concept of [/administrative/i,/project[- ]scoped/i,/provider/i,/client/i,/local (?:approval|decision|confirmation)/i,/recover/i,/cache/i,/tokens/i,/expected/i,/verification|verify/i])assert.match(guide,concept)
  const names=new Set(tools.map(tool=>tool.name))
  for(const name of ['factory_capabilities','factory_onboard','factory_select','factory_catalog','factory_subscription','factory_create','factory_activities','factory_progress','factory_diagnose','factory_decision','factory_report']){
    assert.ok(names.has(name),'Missing administrative tool '+name)
    assert.ok(guide.includes(name),'Missing guide step '+name)
  }
  const projectTools=new Set(['factory_activities','factory_progress','factory_report','factory_request_review','factory_request_feature','factory_request_settings','factory_request_action'])
  for(const name of new Set(guide.match(/\bfactory_[a-z][a-z_]*\b/g)||[]))assert.ok(names.has(name)||projectTools.has(name),'Unknown MCP tool '+name)
  const examples=[...guide.matchAll(/^```(?:text|plaintext|prompt)[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm)].map(match=>match[1])
  assert.ok(examples.length>=4,'Provide copyable prompts for the walkthrough')
  const prompts=examples.join('\n')
  for(const step of [/factory_(?:onboard|select|capabilities)/,/factory_create/,/factory_(?:progress|activities)/,/factory_(?:report|diagnose|decision)/])assert.match(prompts,step)
  const create=tools.find(tool=>tool.name==='factory_create').inputSchema
  for(const field of ['projectId','kind','goal','revision','workspaceBranch','draftOnly'])assert.ok(Object.hasOwn(create.properties,field))
})

test('four offline demos have accessible controls and deterministic animated GIF downloads',t=>{
  const first=makeSut(t),second=makeSut(t)
  const files=new Set(),animations=new Set()
  const play=figure=>{
    const control=[...figure.querySelectorAll('button')].find(node=>/play|show animation|animate/i.test(node.getAttribute('aria-label')||node.textContent))
    assert.ok(control,'Provide an accessible play button')
    assert.equal(control.disabled,false)
    assert.equal(figure.querySelector('img[src^="data:image/gif"]'),null)
    control.click()
    const image=figure.querySelector('img[src^="data:image/gif;base64,"]')
    assert.ok(image?.getAttribute('alt')?.trim(),'Give the animation a text alternative')
    const download=figure.querySelector('a[download]')
    assert.match(download.download,/\.gif$/i)
    assert.equal(download.href,image.src)
    const bytes=Buffer.from(download.href.split(',')[1],'base64')
    inspectGif(bytes)
    const stop=[...figure.querySelectorAll('button')].find(node=>/stop|pause|static|still/i.test(node.getAttribute('aria-label')||node.textContent))
    assert.ok(stop,'Provide a control to return to the static alternative')
    stop.click()
    assert.ok(!image.isConnected||image.hidden||!image.getAttribute('src')?.startsWith('data:image/gif')||image.closest('[hidden]'))
    return {file:download.download,bytes}
  }
  for(const [index,figure] of first.figures.entries()){
    const result=play(figure)
    assert.deepEqual(play(second.figures[index]),result)
    files.add(result.file);animations.add(result.bytes.toString('base64'))
  }
  assert.equal(files.size,4)
  assert.equal(animations.size,4)
  const captions=first.figures.map(figure=>figure.querySelector('figcaption').textContent).join('\n')
  for(const topic of [/connect/i,/request|create/i,/monitor|progress/i,/approv|decision/i,/result|report|review/i])assert.match(captions,topic)
})
