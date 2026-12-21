import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {runCli,verifyRelease} from '../scripts/verify-release.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
function makeSut({debianOnly=false,tree='b'.repeat(40)}={}) {
  const repo='ayrtonmsa/engineer-factory', prefix='https://api.github.com/repos/'+repo
  const version='1.2.3',tag='v'+version,head='a'.repeat(40),original='c'.repeat(40)
  const input={version,revision:'d'.repeat(40),runId:'42',installers:['Factory.exe','Factory.zip']}
  const run={id:42,run_attempt:2,status:'completed',conclusion:'success',event:'push',head_branch:tag,head_sha:head,
    path:'.github/workflows/validate.yml',repository:{full_name:repo},head_repository:{full_name:repo}}
  const release={id:15,tag_name:tag,draft:false,prerelease:false,published_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z'}
  const job=(name,...steps)=>({name,run_id:42,run_attempt:2,head_sha:head,status:'completed',conclusion:'success',
    steps:steps.map(name=>({name,status:'completed',conclusion:'success'}))})
  const checkout='Run actions/checkout@v4',node='Run actions/setup-node@v4'
  const producer=[checkout,node,'Install desktop metadata validators','Build and check the Ubuntu candidate',
    'Cross-build verified local assistant','Verify guest contents, producer receipts and upload inventory',
    'Retain independent release evidence','Run actions/upload-artifact@v4']
  const hostSteps=[checkout,node,'Run actions/download-artifact@v4','Run node --test tests/host-native.test.mjs']
  const jobs=[job('standalone',checkout,'Preserve the original tag object independently of checkout',
    'Check outgoing history and distribution sources','Run pnpm/action-setup@v4',node,
    'Run pnpm install --frozen-lockfile','Run pnpm test'),
    job('ubuntu-package (ubuntu-24.04, amd64)',...producer),job('ubuntu-package (ubuntu-24.04-arm, arm64)',...producer),
    job('host (windows-latest, amd64)',...hostSteps,'Check Windows refusal of unattended installation'),
    job('host (macos-latest, arm64)',...hostSteps,'Verify Mac disk image and compile dialog scripts')].map((item,i)=>({...item,id:i+1}))
  const bodies=new Map(), artifacts=[]
  for(const [arch,host] of [['amd64','Factory.exe'],['arm64','Factory.zip']]) {
    const files=[`engineer-factory_${version}_${arch}.deb`,host].map(name=>{
      const bytes=Buffer.from('fixture-'+name);bodies.set(name,bytes);return [name,bytes.length,hash(bytes)]
    })
    const record=[1,repo,run.path,'42','2','refs/tags/'+tag,original,head,tree,version,arch,...files]
    const [,size,deb]=files[0],[,hostSize,hostHash]=files[1]
    artifacts.push({id:artifacts.length+1,name:`proof-2-${arch}-${size}-${deb}-${hostSize}-${hostHash}-${hash(JSON.stringify(record))}`,
      expired:false,expires_at:'2099-01-01T00:00:00Z',size_in_bytes:120,workflow_run:{id:42,head_sha:head}})
  }
  if(debianOnly){
    for(const name of input.installers)bodies.delete(name)
    delete input.installers
  }
  const checksums=()=>Buffer.from([...bodies].filter(([name])=>name!=='SHA256SUMS').map(([name,bytes])=>hash(bytes)+'  '+name+'\n').join(''))
  bodies.set('SHA256SUMS',checksums())
  const assets=[...bodies].map(([name,bytes],i)=>({id:i+1,name,size:bytes.length,digest:'sha256:'+hash(bytes),state:'uploaded',
    browser_download_url:`https://github.com/${repo}/releases/download/${tag}/${name}`}))
  const ref={ref:'refs/tags/'+tag,object:{type:'tag',sha:original}}
  const manifest={name:'engineer-factory',version}
  const fixture={input,run,jobs,release,assets,artifacts,bodies,ref,manifest,checksums,tree}
  const request=async(url,init)=>{
    assert.equal(init.credentials,'omit');assert.equal(init.redirect,'manual')
    assert.equal(init.headers.Authorization,undefined)
    if(fixture.offline)throw Error('private fixture detail')
    if(!url.startsWith(prefix))return new Response(bodies.get(url.split('/').at(-1)))
    const path=url.slice(prefix.length).split('?')[0]
    if(path==='/actions/runs/42/artifacts')fixture.onArtifactsRead?.(artifacts)
    if(path==='/releases/tags/'+tag)fixture.onReleaseRead?.(release)
    const routes={
      ['/git/ref/tags/'+tag]:ref,['/git/tags/'+original]:{sha:original,tag,object:{type:'commit',sha:head}},
      ['/git/commits/'+head]:{sha:head,tree:{sha:tree}},'/contents/package.json':{encoding:'base64',content:Buffer.from(JSON.stringify(manifest)).toString('base64')},
      ['/releases/tags/'+tag]:release,'/actions/runs/42':run,'/actions/runs/42/attempts/2/jobs':{total_count:fixture.jobCount??jobs.length,jobs},
      '/actions/runs/42/artifacts':{total_count:artifacts.length,artifacts},'/releases/15/assets':assets
    }
    return Response.json(routes[path]??{}, {status:routes[path]?200:404})
  }
  fixture.dependencies={request,reviewedTree:()=>fixture.tree,now:()=>Date.parse('2026-01-01')}
  fixture.verify=()=>verifyRelease(input,fixture.dependencies)
  return fixture
}

test('release audit requires the exact local commit object even when an annotated tag peels to it',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'factory-reviewed-object-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture',
    '-c','user.email=fixture@example.invalid',...args],{
    cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'none'}
  }).trim()
  git('init','--quiet','--object-format=sha1')
  const tree=git('write-tree'),commit=git('commit-tree',tree,'-m','Reviewed fixture')
  git('tag','-a','reviewed','-m','Annotated fixture',commit)
  const annotation=git('rev-parse','refs/tags/reviewed')
  assert.notEqual(annotation,commit)
  assert.equal(git('rev-parse','refs/tags/reviewed^{commit}'),commit)
  const s=makeSut({tree})
  delete s.dependencies.reviewedTree
  s.dependencies.cwd=cwd
  s.input.revision=commit
  const verified=await s.verify()
  assert.equal(verified.status,'verified')
  assert.equal(verified.revision,commit)
  assert.equal(verified.tree,tree)
  assert.notEqual(verified.head,commit)
  s.input.revision=annotation
  assert.deepEqual(await s.verify(),{status:'mismatch',reason:'reviewed_revision_type'})
  s.input.revision=tree
  assert.deepEqual(await s.verify(),{status:'mismatch',reason:'reviewed_revision_type'})
  s.input.revision='0'.repeat(40)
  assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'evidence_unavailable'})
})

test('standalone snapshot can have another commit with the same reviewed tree',async()=>{
  const s=makeSut(),result=await s.verify()
  assert.equal(result.status,'verified');assert.notEqual(result.head,s.input.revision)
  assert.equal(result.head,s.run.head_sha)
  assert.equal(result.original,s.ref.object.sha)
  assert.equal(result.tree,s.tree)
  assert.equal(result.installers.length,4)
  for(const [name,bytes] of s.bodies){
    if(name==='SHA256SUMS')continue
    assert.deepEqual(result.installers.find(item=>item.name===name),{name,size:bytes.length,sha256:hash(bytes)})
  }
})
for(const [name,change,status] of [
  ['different tree',s=>s.tree='e'.repeat(40),'mismatch'],['wrong manifest',s=>s.manifest.version='2.0.0','mismatch'],
  ['main workflow',s=>s.run.head_branch='main','mismatch'],['pull request',s=>s.run.event='pull_request','mismatch'],
  ['old job attempt',s=>s.jobs[0].run_attempt=1,'mismatch'],
  ['skipped privacy',s=>s.jobs[0].steps.find(step=>step.name==='Check outgoing history and distribution sources').conclusion='skipped','mismatch'],
  ['missing retention step',s=>s.jobs[1].steps.splice(-2,1),'inconclusive'],
  ['failed producer verification',s=>s.jobs[2].steps.find(step=>step.name.startsWith('Verify guest')).conclusion='failure','mismatch'],
  ['missing host',s=>s.jobs.pop(),'inconclusive'],['truncated list',s=>s.jobCount=10,'inconclusive'],
  ['duplicate asset',s=>s.assets.push({...s.assets[0],id:100}),'mismatch'],['missing asset',s=>s.assets.shift(),'inconclusive'],
  ['asset URL',s=>s.assets[0].browser_download_url='https://example.invalid/file','mismatch'],
  ['wrong bytes',s=>s.bodies.set(s.assets[0].name,Buffer.alloc(s.assets[0].size)),'mismatch'],
  ['wrong size',s=>s.assets[0].size++,'mismatch'],['old evidence',s=>s.artifacts[0].name=s.artifacts[0].name.replace('proof-2','proof-1'),'inconclusive'],
  ['expired',s=>s.artifacts[0].expired=true,'inconclusive'],['offline',s=>s.offline=true,'inconclusive'],
  ['altered proof',s=>s.artifacts[0].name=s.artifacts[0].name.slice(0,-2)+'ff','mismatch'],
  ['tag replaced',s=>s.ref.object={type:'commit',sha:s.run.head_sha},'mismatch']
])test('release audit rejects '+name,async()=>{
  const s=makeSut();change(s);const result=await s.verify()
  assert.equal(result.status,status);assert.doesNotMatch(JSON.stringify(result),/private fixture detail/)
})

for(const [index,job] of makeSut().jobs.entries()){
  test('release audit requires every distribution step in '+job.name,async()=>{
    for(const [position,step] of job.steps.entries()){
      for(const outcome of ['missing','skipped','failure']){
        const s=makeSut(),steps=s.jobs[index].steps
        if(outcome==='missing')steps.splice(position,1)
        else steps[position].conclusion=outcome
        const expected=outcome==='missing'
          ?{status:'inconclusive',reason:'required_step_missing'}
          :{status:'mismatch',reason:'required_step_failed'}
        assert.deepEqual(await s.verify(),expected,step.name+' '+outcome)
      }
    }
  })
}

for(const [variant,change,status,reason,code] of [
  ['renamed installer',s=>s.assets[0].name='renamed.deb','mismatch','unexpected_asset',1],
  ['extra installer',s=>s.assets.push({...s.assets[0],id:100,name:'extra.deb'}),'mismatch','unexpected_asset',1],
  ['missing installer',s=>s.assets.shift(),'inconclusive','asset_missing',2],
  ['missing checksums',s=>s.assets.pop(),'inconclusive','asset_missing',2]
])test('release CLI classifies a '+variant,async()=>{
  const s=makeSut(),output=[]
  change(s)
  const {version,revision,runId,installers}=s.input
  assert.equal(await runCli([version,revision,runId,...installers],s.dependencies,line=>output.push(line)),code)
  assert.deepEqual(output.map(line=>JSON.parse(line)),[{status,reason}])
})

test('the default Debian-only inventory still requires both producer proofs',async()=>{
  const s=makeSut({debianOnly:true}),output=[]
  const {version,revision,runId}=s.input
  assert.equal(await runCli([version,revision,runId],s.dependencies,line=>output.push(line)),0)
  const result=JSON.parse(output[0])
  assert.equal(result.status,'verified')
  assert.deepEqual(result.installers.map(item=>item.name),[
    `engineer-factory_${version}_amd64.deb`,`engineer-factory_${version}_arm64.deb`
  ])
  for(const proof of [...s.artifacts]){
    s.artifacts.splice(s.artifacts.indexOf(proof),1)
    assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'producer_evidence_missing'})
    s.artifacts.push(proof)
  }
})

test('release audit distinguishes incomplete and duplicated step evidence',async()=>{
  const incomplete=makeSut(),duplicate=makeSut()
  incomplete.jobs[0].steps[1].conclusion=null
  duplicate.jobs[0].steps.push({...duplicate.jobs[0].steps[1]})
  assert.deepEqual(await incomplete.verify(),{status:'inconclusive',reason:'required_step_incomplete'})
  assert.deepEqual(await duplicate.verify(),{status:'mismatch',reason:'duplicate_step'})
})

test('release audit requires a valid producer expiration on both reads',async()=>{
  for(const at of [1,2])for(const value of [undefined,null,'invalid','2099-01-01','2026-02-30T00:00:00Z','2026-01-01T24:00:00Z']){
    const s=makeSut();let reads=0
    s.onArtifactsRead=artifacts=>{if(++reads===at)artifacts[0].expires_at=value}
    assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'producer_expiration_unavailable'})
    assert.equal(reads,at)
  }
})

test('release audit rejects producer evidence at expiration and rechecks the clock',async()=>{
  const expiration='2026-01-01T00:00:00.001Z'
  const valid=makeSut()
  valid.artifacts[0].expires_at=expiration
  assert.equal((await valid.verify()).status,'verified')
  for(const at of [1,2]){
    const s=makeSut();let reads=0
    s.artifacts[0].expires_at=expiration
    s.onArtifactsRead=()=>{reads++}
    s.dependencies.now=()=>Date.parse(expiration)-(reads<at?1:0)
    assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'producer_evidence_expired'})
    assert.equal(reads,at)
  }
})

for(const field of ['published_at','updated_at']){
  test('release audit requires valid and stable '+field+' on both reads',async()=>{
    for(const at of [1,2])for(const value of [undefined,'invalid','2026-02-30T00:00:00Z']){
      const s=makeSut();let reads=0
      s.onReleaseRead=release=>{if(++reads===at)release[field]=value}
      assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'release_dates_unavailable'})
      assert.equal(reads,at)
    }
    const s=makeSut();let reads=0
    s.onReleaseRead=release=>{if(++reads===2)release[field]='2026-01-01T00:00:01Z'}
    assert.deepEqual(await s.verify(),{status:'mismatch',reason:'evidence_changed'})
    assert.equal(reads,2)
  })
}

test('release audit rejects oversized, short, empty and altered downloads with unchanged metadata',async()=>{
  for(const delta of [1,-1,0,null]){
    const s=makeSut(),asset=s.assets[0]
    s.bodies.set(asset.name,Buffer.alloc(delta===null?0:asset.size+delta,42))
    assert.deepEqual(await s.verify(),{status:'mismatch',reason:'asset_bytes'})
  }
})

test('release audit stops reading immediately on excess installer bytes',async()=>{
  const s=makeSut(),asset=s.assets[0],request=s.dependencies.request
  let resumed=false,closed=false
  s.dependencies.request=async(url,init)=>url===asset.browser_download_url?{status:200,body:(async function*(){
    try{yield Buffer.alloc(asset.size);yield Buffer.alloc(1);resumed=true}
    finally{closed=true}
  })()}:request(url,init)
  assert.deepEqual(await s.verify(),{status:'mismatch',reason:'asset_bytes'})
  assert.equal(resumed,false);assert.equal(closed,true)
})

test('general metadata response limits remain inconclusive',async()=>{
  const s=makeSut()
  s.dependencies.request=async()=>new Response(Buffer.alloc(4*1024**2+1))
  assert.deepEqual(await s.verify(),{status:'inconclusive',reason:'response_limit'})
})

for(const [status,code,change] of [
  ['verified',0,()=>{}],['mismatch',1,s=>s.tree='e'.repeat(40)],['inconclusive',2,s=>s.offline=true]
])test('release CLI emits sanitized JSON and exit code '+code+' for '+status,async()=>{
  const s=makeSut(),output=[];change(s)
  const {version,revision,runId,installers}=s.input
  const actual=await runCli([version,revision,runId,...installers],s.dependencies,line=>output.push(line))
  assert.equal(actual,code);assert.equal(output.length,1)
  const result=JSON.parse(output[0])
  assert.equal(result.status,status)
  assert.deepEqual(result,await s.verify())
  assert.doesNotMatch(output[0],/private fixture detail/)
})

test('release audit refuses a replaced proof even when its producer record is unchanged',async()=>{
  const s=makeSut()
  let reads=0
  s.onArtifactsRead=artifacts=>{if(++reads===2)artifacts[0].id+=100}
  assert.deepEqual(await s.verify(),{status:'mismatch',reason:'proof_changed'})
  assert.equal(reads,2)
})

test('changing the release and its checksums cannot replace producer evidence',async()=>{
  const s=makeSut(),asset=s.assets[0],bytes=Buffer.alloc(asset.size,42)
  s.bodies.set(asset.name,bytes);asset.digest='sha256:'+hash(bytes)
  const sums=s.checksums();s.bodies.set('SHA256SUMS',sums)
  Object.assign(s.assets.at(-1),{size:sums.length,digest:'sha256:'+hash(sums)})
  assert.deepEqual(await s.verify(),{status:'mismatch',reason:'asset_provenance'})
})
