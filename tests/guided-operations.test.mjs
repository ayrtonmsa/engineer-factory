import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {makeSut} from './parity-fixture.mjs'
import {discoverProjects,registerFolders} from '../factory/guided-setup.mjs'
import {annotateThreads,selectedFeedback} from '../src/pull-feedback.mjs'
import {reviewBatch} from '../factory/review-batch.mjs'
import {importReason} from '../src/connectors.mjs'
import {hasNewDiagnostics} from '../src/activity-lint.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {git} from '../src/files.mjs'

test('discovery asks about a separate instruction source, skipping copies and preserving existing projects',async t=>{
  const {root,app,project,repository}=makeSut(t)
  for(const name of ['backup-repo','second']){
    const repo=join(root,name)
    git(root,['clone','--no-hardlinks',repository,repo])
    const external=join(repo,'.worktrees','docs')
    mkdirSync(external,{recursive:true})
    writeFileSync(join(external,'AGENTS.md'),'Synthetic source')
  }
  const command=(...args)=>app.command(...args)
  const rows=discoverProjects(root,await command('factory.projects'))
  assert.equal(rows.length,2)
  const target=rows.find(r=>!r.existing)
  const choices=['0','1','preview']
  const grants=[]
  const saved=await registerFolders(command,{folder:()=>root,tr:(_,en)=>en,
    multi:()=>[String(rows.indexOf(target))],choose:()=>choices.shift(),show:()=>{},
    confirm:(_,packet)=>packet[0].instructionsRoot===target.sources[1]},id=>grants.push(id))
  assert.equal(saved.length,1)
  assert.deepEqual(grants,[saved[0].projectId])
  assert.equal(app.store.get('projects',grants[0]).instructionsRoot,target.sources[1])
  assert.equal(app.store.get('projects',project.id).instructionsRoot,project.instructionsRoot)
})

test('inline replies follow paginated thread state and stale selections are refused',async()=>{
  const url='https://github.com/example/fixture/pull/4'
  const item={url,kind:'pull',provider:'github',pull:{state:'open',head:{sha:'head'}},
    reviews:[{kind:'inline',id:7,body:'Issue'},{kind:'inline',id:8,replyTo:7,body:'Reply'},{kind:'inline',id:9,body:'Closed'}]}
  let pages=0
  await annotateThreads(item,async(_,args)=>{
    const last=++pages===2
    assert.equal(args.includes('after=more'),last)
    const reviewThreads={nodes:[{isResolved:last,isOutdated:false,comments:{nodes:[{databaseId:last?9:7}]}}],
      pageInfo:{hasNextPage:!last,endCursor:'more'}}
    return {stdout:JSON.stringify({data:{repository:{pullRequest:{headRefOid:'head',reviewThreads}}}})}
  },{})
  const select=id=>selectedFeedback({items:[item]},{url,headSha:'head',ids:[id]})
  assert.equal(select('8').items[0].reviews.length,1)
  assert.throws(()=>select('9'),/Refresh/)
  item.pull.head.sha='different'
  assert.throws(()=>select('7'),/current open PR/)
})

test('review batch stops before more imports on shared errors and avoids duplicated activity on retry',async()=>{
  const urls=[1,2,3].map(n=>'https://github.com/example/fixture/pull/'+n)
  const input={projectId:'fixture',provider:'codex',urls,goal:'Review',tokens:5000000,maxAttempts:30,maxCallsPerProvider:30}
  let fail=true,imports=0,approvals=0
  const command=async(name,args)=>{
    if(name==='task.limits-preview'){
      assert.equal(args.profile,'code-review')
      assert.deepEqual(args.overrides,{tokens:5000000,maxAttempts:30,maxCallsPerProvider:30})
      return {limits:{...args.overrides,maxRemediationRounds:0},origins:{tokens:'activity'},digest:'limits'}
    }
    if(name==='source.import'){
      imports++
      assert.equal(args.followRelated,false)
      return fail?{items:[],errors:[{reason:'authentication_required'}]}:{items:[{}],errors:[],id:args.links[0]}
    }
    if(name==='git.prepare-imported-pr')return {id:args.url,headSha:'head',digest:'fixture'}
    if(name==='factory.match-pr')return args.url===urls[0]?{id:'known'}:null
    if(name==='task.create'){
      assert.equal(args.limitSelection.digest,'limits')
      assert.equal(args.limits.tokens,5000000)
      assert.equal(args.limits.maxAttempts,30)
      return {id:args.gitSnapshotId}
    }
    assert.equal(args.projectId,input.projectId)
    assert.equal(args.reviewDelegation,true)
    assert(urls.slice(1).includes(args.id))
    if(name==='task.start-preview')return {blocked:[],startDigest:'review-'+args.id}
    assert.equal(name,'task.start')
    assert.equal(args.startDigest,'review-'+args.id)
    if(args.id===urls[1])throw Error('Review selection changed.')
  }
  const run=()=>reviewBatch({command,approve:()=>{approvals++}},input)
  assert.equal((await run()).rows[0].reason,'authentication_required')
  assert.equal(imports,1)
  assert.equal(approvals,1)
  fail=false
  assert.deepEqual((await run()).rows.map(r=>r.status),['existing_activity','stale_preview','started'])
  assert.equal(approvals,4)
})

test('diagnostic matching tolerates line shifts but rejects new code with the same rule and text',()=>{
  const issue={ruleId:'example',severity:2,message:'Example',line:1}
  const check=text=>hasNewDiagnostics([issue],[{...issue,line:2}],'original','\n'+text)
  assert.equal(check('  original'),false)
  assert.equal(check('replacement'),true)
  for(const [text,reason] of [['HTTP 404','access_or_resource_unavailable'],['HTTP 429','rate_limited'],
    ['ENOTFOUND','network_unavailable'],['HTTP 401','authentication_required']]){
    assert.equal(importReason(Error(text)),reason)
  }
})

test('paginated reports bind continuation to the original digest and preserve Unicode',async()=>{
  const markdown='x'.repeat(17999)+'🌿finish'
  const args={projectId:'fixture',id:'review'}
  const run=extra=>dispatch({scope:()=>['fixture'],ui:{},command:async name=>name==='factory.activities'?[args]:
    {reviewReport:{complete:true,verdict:'fixture',digest:'same',markdown}}},'factory_report',{...args,...extra})
  const {report}=await run()
  const offset=report.nextOffset
  await assert.rejects(run({offset,digest:'other'}),/changed/)
  const next=await run({offset,digest:report.digest})
  assert.equal(report.markdown+next.report.markdown,markdown)
  assert.equal(next.report.nextOffset,null)
})

test('batch isolates PR failures and only offers verified rows at each approval',async()=>{
  const urls=[1,2,3,4,5,6].map(n=>'https://github.com/example/fixture/pull/'+n)
  const failure={reason:'head_changed',headSha:'a'.repeat(40),importedHeadSha:'b'.repeat(40),nextAction:'refresh_pr_and_verify_refs'}
  const approvals=[]
  const command=async(name,args)=>{
    if(name==='task.limits-preview')return {}
    if(name==='source.import')return args.links[0]===urls[0]?{errors:[{reason:'access_or_resource_unavailable'}]}:
      {errors:[],items:[{}],id:args.links[0]}
    if(name==='git.prepare-imported-pr'){
      assert.equal(args.diagnostics,true)
      if(args.url===urls[1])return {failure}
      if(args.url===urls[2])throw Error('private stderr')
      return {id:args.url,headSha:'head'}
    }
    if(name==='factory.match-pr')return null
    if(name==='task.create'){
      if(args.sourceImportId===urls[3])throw Error('private stderr')
      return {id:args.sourceImportId}
    }
    if(name==='task.start-preview')return {blocked:[],startDigest:args.id}
    assert.equal(name,'task.start')
    if(args.id===urls[4])throw Error('private stderr')
  }
  const approve=(pt,en,data)=>approvals.push(structuredClone(data))
  const result=await reviewBatch({command,approve},{projectId:'fixture',provider:'codex',urls,goal:'Review'})
  assert.deepEqual(result.rows.map(row=>row.status),['import_failed','snapshot_failed','snapshot_failed','check_activities','check_activities','started'])
  assert.deepEqual(result.rows[1],{url:urls[1],status:'snapshot_failed',...failure})
  assert.deepEqual(approvals[1].prepared.map(item=>item.row.url),urls.slice(3))
  assert.deepEqual(approvals[2].map(item=>item.row.url),urls.slice(4))
  assert.doesNotMatch(JSON.stringify(result),/private stderr/)
})
