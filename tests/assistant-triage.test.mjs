import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {taskFromPrompt,recordTriageProviders,runQueuedRecovery,displayedExecution,operations,postExecuteTriageFixture,postExecuteTriageProject,approvedRecoveryPlan} from './assistant-fixture.mjs'

for(const name of ['resume','answer']){
  const modules=new Map([
    ['empty',''],
    ['script','const prior = 1\n'],
    ['invalid','const prior =\nexport const value = prior\n'],
    ['exported','export const prior = 1\n'],
    ['rename','const prior = 1\nexport const value = prior\n'],
  ])
  const scenarios=['restore','create','quoted-new','quoted-tracked','ignore-root','ignore-nested','ignore-unrelated',...modules.keys()]
    .flatMap(mode=>[[mode,3],[mode,4]])
  scenarios.push(['partial',3])
  for(const [mode,remaining] of scenarios){
    test(`${name} forecasts triage after ${mode} with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const restore=mode==='restore' || mode==='partial'
      const typed=modules.has(mode),quoted=mode.startsWith('quoted-')
      const tracked=mode==='quoted-tracked'
      const rename=mode==='rename'
      const ignore=mode.startsWith('ignore-')
      const task=read(),path=ignore?(mode==='ignore-root'?'.gitignore':'nested/.gitignore'):
        restore?'file.txt':typed?'module.ts':quoted?'café.test.js':'later.test.js'
      const hidden=mode==='ignore-nested'?'nested/local.test.js':'local.test.js'
      if(ignore){
        mkdirSync(join(task.cwd,'nested'),{recursive:true})
        writeFileSync(join(task.cwd,path),'local.test.js\n')
        if(mode==='ignore-unrelated')writeFileSync(join(task.cwd,'.gitignore'),'local.test.js\n')
        writeFileSync(join(task.cwd,hidden),'export const hidden = true\n')
        assert.equal(git(task.cwd,['check-ignore','--',hidden]),hidden)
      }
      if(restore)writeFileSync(join(task.cwd,path),'Local edit')
      if(quoted)git(task.cwd,['config','core.quotePath','true'])
      if(tracked){
        writeFileSync(join(task.cwd,path),'export const regression = false\n')
        git(task.cwd,['add','--',path])
        assert.equal(git(task.cwd,['ls-files','-z','--',path]),path+'\0')
      }
      if(typed)writeFileSync(join(task.cwd,path),modules.get(mode))
      if(mode!=='restore' && !typed)writeFileSync(join(task.cwd,'guide.md'),'Unrelated documentation')
      const baseline=workspaceDigest(task.cwd)
      const pathPattern=restore?'^file\\.txt$':typed?'\\.ts$':'\\.test\\.js$'
      const {project,frozen}=postExecuteTriageProject(app,repository,task,pathPattern)
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:[path],instructionDigest:frozen.digest})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:typed,testBeforeReview:true,testEvidence:restore?{baseline,status:'passed'}:undefined,
        limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.deepEqual(before.stages.slice(before.stageIndex,before.stageIndex+4),['execute','simplify','documentation-check','quality'])
      assert.deepEqual(previewFocusedTests(before).paths,restore || typed || tracked?[path]:[])
      if(typed){
        assert.equal(app.workflows.privateRenameSource(before,path),rename)
        app.workflows.assessActivityLint=async current=>({changes:[],evidence:{baseline:current.baseline,
          paths:[path],status:'passed',errors:0,warnings:0,onChangedLines:0,diagnostics:[]}})
      }
      const clean={summary:'Synthetic route',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const content=ignore?'# Reveal local tests\n':rename?modules.get(mode).replaceAll('prior','candidate'):'export const regression = true\n'
      const original=ignore?'local.test.js\n':restore?'Local edit':tracked?'export const regression = false\n':modules.get(mode)
      const change=original?{path,baseSha256:digest(Buffer.from(original)),
        edits:[{search:original,replacement:restore?'before':content,startLine:null}]}:{path,content}
      results.push({...clean,paths:[path],proposals:[{title:'Apply fixture edit',reason:'Exercise the resulting diff',changes:[change]}]})
      if(!restore && !rename)results.push({...clean})
      results.push({...clean,documentation:plan.documentation})
      const expected=['execute',...(restore || rename?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining)
      while(results.length<expected.length)results.push({...clean})
      const reachesTests=mode!=='partial' && mode!=='ignore-unrelated' && expected.includes('quality')
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesTests?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachesTests)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      assert.notEqual(finished.baseline,baseline)
      assert.deepEqual(previewFocusedTests(finished).paths,mode==='partial' || mode==='ignore-unrelated'?[]:[ignore?hidden:path])
      assert.equal(readFileSync(join(task.cwd,path),'utf8'),restore?'before':content)
      assert.equal(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'),restore)
      assert.equal(events.some(event=>event.type==='private_renames_verified'),rename)
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      if(quoted){
        const simplify=taskFromPrompt(calls[1])
        assert.deepEqual(simplify.writablePaths,[path])
      }
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
        expected.map(stage=>[stage,'codex']))
      assert.equal(calls.length,expected.length)
      assert.deepEqual(triage,reachesTests?['gemini']:[])
    })
  }

  for(const mode of ['root','nested','unmatched','outside','tracked'])for(const remaining of [3,4]){
    test(`${name} restores ${mode} ignore rules with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const task=read(),nested=mode==='nested' || mode==='outside'
      const rule=nested?'nested/.gitignore':'.gitignore'
      const local=mode==='nested'?'nested/local.txt':'local.txt'
      const planned='later.test.js'
      const original=mode==='unmatched'?'other.txt\n':'local.txt\n'
      const edited='# Local rule removed\n'
      const disappears=mode==='root' || mode==='nested'
      mkdirSync(join(task.cwd,'nested'),{recursive:true})
      writeFileSync(join(task.cwd,rule),original)
      git(task.cwd,['add','--',rule])
      if(mode==='tracked'){
        writeFileSync(join(task.cwd,local),'Tracked baseline')
        git(task.cwd,['add','-f','--',local])
      }
      git(task.cwd,['commit','-m','Synthetic ignore baseline'])
      const baseSha=git(task.cwd,['rev-parse','HEAD'])
      writeFileSync(join(task.cwd,rule),edited)
      writeFileSync(join(task.cwd,local),'Preserved local content')
      const inventory=()=>git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
      assert.deepEqual(inventory(),mode==='tracked'?[]:[local])
      const baseline=workspaceDigest(task.cwd)
      const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:[rule,planned],instructionDigest:frozen.digest})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseSha,baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:false,testBeforeReview:true,limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert(!before.plan.paths.includes(local))
      assert.deepEqual(previewFocusedTests(before).paths,[])
      const clean={summary:'Synthetic ignore restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      results.push({...clean,paths:[rule],proposals:[{title:'Restore ignore rule',reason:'Restore the approved file',
        changes:[{path:rule,baseSha256:digest(Buffer.from(edited)),edits:[{search:edited,replacement:original,startLine:null}]}]}]},
        {...clean,documentation:plan.documentation},{...clean},{...clean})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      // Four attempts also permit creating the planned test and running simplify.
      const reachable=disappears || remaining===4
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachable?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachable)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic failure after restoration')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),original)
      assert.equal(readFileSync(join(task.cwd,local),'utf8'),'Preserved local content')
      assert.deepEqual(inventory(),disappears || mode==='tracked'?[]:[local])
      assert.deepEqual(previewFocusedTests(finished).paths,disappears?[planned]:[])
      assert(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'))
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      const expected=['execute','documentation-check','quality','review'].slice(0,remaining)
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
        expected.map(stage=>[stage,'codex']))
      assert.equal(calls.length,expected.length)
      assert.deepEqual(triage,disappears?['gemini']:[])
    })
  }
}
