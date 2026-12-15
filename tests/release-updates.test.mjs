import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {architecture,downloadRelease,due,latest,selectRelease} from '../factory/release-updates.mjs'

function makeSut(t,arch=architecture()){
  const root=mkdtempSync(join(tmpdir(),'factory-feed-'))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const name='engineer-factory_0.2.0_'+arch+'.deb'
  const body='fixture'
  const asset={name,browser_download_url:'https://github.com/ayrtonmsa/engineer-factory/releases/download/v0.2.0/'+name,
    size:body.length,state:'uploaded',digest:'sha256:'+createHash('sha256').update(body).digest('hex')}
  const release={tag_name:'v0.2.0',draft:false,prerelease:false,body:'New features',assets:[asset]}
  return {release,asset,root,body,selected:selectRelease(release,'0.2.0-alpha.3',arch)}
}

test('daily checks are opt-in and accept only newer stable releases for the requested CPU',async t=>{
  assert.equal(due(null),false)
  assert.equal(due({enabled:false,lastCheck:0}),false)
  assert.equal(due({enabled:true,lastCheck:1},86400000),false)
  assert.equal(due({enabled:true,lastCheck:1},86400001),true)
  assert.equal(architecture('arm64'),'arm64')
  assert.throws(()=>architecture('ia32'))
  const {release,selected}=makeSut(t)
  assert.equal(selectRelease(release,'0.2.0'),null)
  assert.equal(selectRelease(release,'0.10.0'),null)
  assert.equal(selectRelease(release,'0.1.4').version,'0.2.0')
  assert.deepEqual(await latest('0.1.4',async(url,init)=>{
    assert.equal(url,'https://api.github.com/repos/ayrtonmsa/engineer-factory/releases/latest')
    assert.equal(init.credentials,'omit')
    assert.equal(init.redirect,'manual')
    return Response.json(release)
  }),selected)
  assert.equal(makeSut(t,'arm64').selected.arch,'arm64')
})

test('ambiguous metadata, missing hashes, mismatched origins and bad redirects are rejected',async t=>{
  const {release,asset,selected,root}=makeSut(t)
  for(const override of [{prerelease:true},{draft:true},{tag_name:'v0.2.0-rc.1'},
    {assets:[asset,asset]},{assets:[{...asset,digest:null}]},{assets:[{...asset,size:0}]},
    {assets:[{...asset,browser_download_url:'https://example.invalid'}]}])
    assert.throws(()=>selectRelease({...release,...override},'0.1.4'))
  await assert.rejects(latest('0.1.4',async()=>new Response(null,{status:403})))
  await assert.rejects(downloadRelease(selected,root,async()=>Response.redirect('https://example.invalid')))
  for(const bytes of ['fix','changed','too long'])await assert.rejects(downloadRelease(selected,root,async()=>new Response(bytes)))
  assert.deepEqual(readdirSync(root),[])
})

test('download streams to a private file and verifies exact bytes after the asset redirect',async t=>{
  const {selected,body,root}=makeSut(t)
  const file=await downloadRelease(selected,root,async(url,init)=>{
    assert.equal(init.credentials,'omit')
    return url===selected.url?Response.redirect('https://release-assets.githubusercontent.com/fixture'):new Response(body)
  })
  assert.equal(readFileSync(file,'utf8'),body)
  assert.equal(statSync(file).mode&0o777,0o600)
})
